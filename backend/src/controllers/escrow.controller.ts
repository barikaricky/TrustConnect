import { Request, Response } from 'express';
import path from 'path';
import fs from 'fs';
import { getNextSequence, collections, Transaction } from '../database/connection';
import { notifyUser } from './notification.controller';
import { initializePaystackTransaction, verifyPaystackTransaction } from '../services/paystack.service';
import {
  transitionToJobDone,
  releaseFunds,
  requestRevision,
  processAutoReleases,
} from '../services/escrowStateMachine';
import { generateDisputeSummary } from '../services/aiModeratorService';

/**
 * Escrow Controller
 * Module 4: Escrow Payment System — Paystack
 * - Fund escrow through Paystack checkout
 * - Verify payment / Webhook
 * - Release funds on job completion
 * - Commission calculation (10%)
 */


/* ─────────────────────────────────────────────────────────────
 * POST /api/escrow/fund
 * Initialize escrow funding via Paystack
 * Idempotency: Uses idempotencyKey to prevent double charges
 * ───────────────────────────────────────────────────────────── */
export async function fundEscrow(req: Request, res: Response) {
  try {
    const { quoteId, customerId, idempotencyKey } = req.body;

    if (!quoteId || !customerId) {
      return res.status(400).json({ success: false, message: 'quoteId and customerId are required' });
    }

    // Idempotency check
    if (idempotencyKey) {
      const existing = await collections.transactions().findOne({ idempotencyKey });
      if (existing) {
        const authorizationUrl = existing.metadata?.paystackAuthorizationUrl;
        if (existing.status !== 'pending' || typeof authorizationUrl !== 'string') {
          return res.status(409).json({
            success: false,
            message: existing.status === 'pending'
              ? 'The previous checkout could not be resumed. Start a new payment request.'
              : 'This payment request has already been processed. Start a new payment request if needed.',
          });
        }
        return res.json({
          success: true,
          message: 'Payment already initiated',
          transaction: existing,
          paystack: {
            authorization_url: authorizationUrl,
            access_code: existing.paystackAccessCode || '',
            reference: existing.paymentRef || '',
          },
          duplicate: true,
        });
      }
    }

    const quote = await collections.quotes().findOne({ id: Number(quoteId) });
    if (!quote) {
      return res.status(404).json({ success: false, message: 'Quote not found' });
    }
    if (quote.status !== 'accepted') {
      return res.status(400).json({ success: false, message: 'Quote must be accepted before funding escrow' });
    }
    if (quote.customerId !== Number(customerId)) {
      return res.status(403).json({ success: false, message: 'Unauthorized' });
    }

    // Already funded?
    const existingTx = await collections.transactions().findOne({
      quoteId: quote.id,
      type: 'escrow_fund',
      status: { $in: ['held_in_escrow', 'completed'] },
    });
    if (existingTx) {
      return res.status(400).json({ success: false, message: 'Escrow already funded for this quote' });
    }

    const customer = await collections.users().findOne({ id: Number(customerId) });
    if (!customer) {
      return res.status(404).json({ success: false, message: 'Customer not found' });
    }

    // Payment reference
    const paymentRef = `TC-ESC-${quote.id}-${Date.now()}`;
    const now = new Date().toISOString();
    const txId = await getNextSequence('transactionId');

    // Pending transaction
    const transaction: Transaction = {
      id: txId,
      bookingId: quote.bookingId,
      quoteId: quote.id,
      type: 'escrow_fund',
      amount: quote.grandTotal,
      fromUserId: quote.customerId,
      toUserId: undefined,
      paymentRef,
      status: 'pending',
      idempotencyKey: idempotencyKey || `auto-${txId}`,
      metadata: {
        laborCost: quote.laborCost,
        materialsCost: quote.materialsCost,
        totalCost: quote.totalCost,
        serviceFee: quote.serviceFee,
        grandTotal: quote.grandTotal,
      },
      createdAt: now,
      updatedAt: now,
    };

    await collections.transactions().insertOne(transaction);

    if (!process.env.PAYSTACK_SECRET_KEY?.trim()) {
      await collections.transactions().updateOne(
        { id: txId },
        { $set: { status: 'failed', updatedAt: new Date().toISOString() } }
      );
      return res.status(503).json({ success: false, message: 'Paystack is not configured' });
    }

    try {
      const paystack = await initializePaystackTransaction({
        email: customer.email || `${customer.phone}@trustconnect.ng`,
        amountNaira: quote.grandTotal,
        reference: paymentRef,
        metadata: {
          quoteId: quote.id,
          customerId: quote.customerId,
          artisanUserId: quote.artisanUserId,
          transactionId: txId,
          type: 'escrow_fund',
        },
      });

      await collections.transactions().updateOne(
        { id: txId, status: 'pending' },
        {
          $set: {
            paymentRef: paystack.reference,
            paystackRef: paystack.reference,
            paystackAccessCode: paystack.access_code,
            'metadata.paystackAuthorizationUrl': paystack.authorization_url,
            updatedAt: new Date().toISOString(),
          },
        }
      );

      return res.status(201).json({
        success: true,
        message: 'Paystack escrow checkout initialized',
        transaction: { id: txId, paymentRef: paystack.reference, amount: quote.grandTotal },
        paystack,
      });
    } catch (paystackError) {
      await collections.transactions().updateOne(
        { id: txId, status: 'pending' },
        { $set: { status: 'failed', updatedAt: new Date().toISOString() } }
      );
      console.error('Paystack escrow initialization failed:', paystackError);
      return res.status(502).json({ success: false, message: 'Could not initialize Paystack checkout' });
    }
  } catch (error) {
    console.error('Fund escrow error:', error);
    return res.status(500).json({ success: false, message: 'Failed to initialize escrow' });
  }
}

/* ─────────────────────────────────────────────────────────────
 * POST /api/escrow/verify
 * Customer-initiated payment verification after redirect
 * ───────────────────────────────────────────────────────────── */
export async function verifyPayment(req: Request, res: Response) {
  try {
    const { paymentRef } = req.body;

    if (!paymentRef) {
      return res.status(400).json({ success: false, message: 'paymentRef is required' });
    }

    const tx = await collections.transactions().findOne({ paymentRef, type: 'escrow_fund' });
    if (!tx) {
      return res.status(404).json({ success: false, message: 'Transaction not found' });
    }
    if (Number((req as any).user?.userId) !== tx.fromUserId) {
      return res.status(403).json({ success: false, message: 'Unauthorized escrow payment verification' });
    }

    if (tx.status === 'held_in_escrow') {
      return res.json({ success: true, message: 'Escrow funded', transaction: tx });
    }

    if (tx.status !== 'pending') {
      return res.status(400).json({ success: false, message: 'Transaction is not pending' });
    }

    const payment = await verifyPaystackTransaction(paymentRef);
    if (
      payment.reference !== paymentRef ||
      payment.status !== 'success' ||
      payment.currency !== 'NGN' ||
      payment.amount !== Math.round(tx.amount * 100)
    ) {
      return res.status(400).json({ success: false, message: 'Paystack payment verification failed' });
    }

    await processSuccessfulPayment(tx.id, req);
    const updated = await collections.transactions().findOne({ id: tx.id });
    if (updated?.status !== 'held_in_escrow') {
      return res.status(409).json({ success: false, message: 'Escrow funding could not be completed' });
    }
    return res.json({ success: true, message: 'Payment verified. Escrow funded.', transaction: updated });
  } catch (error) {
    console.error('Paystack escrow verification failed:', error);
    return res.status(502).json({ success: false, message: 'Paystack verification failed' });
  }
}

/**
 * Internal: Process a successful payment — fund the escrow
 */
export async function processSuccessfulPayment(transactionId: number, req: Request) {
  const now = new Date().toISOString();
  const tx = await collections.transactions().findOne({ id: transactionId });
  if (!tx || tx.status !== 'pending') return;

  const claim = await collections.transactions().updateOne(
    { id: transactionId, status: 'pending' },
    { $set: { status: 'held_in_escrow' as const, updatedAt: now } }
  );
  if (claim.modifiedCount !== 1) return;

  // Update the quote's linked booking to 'funded'
  const quote = tx.quoteId ? await collections.quotes().findOne({ id: tx.quoteId }) : null;

  if (quote) {
    // Update or create booking with escrow details
    if (quote.bookingId) {
      await collections.bookings().updateOne(
        { id: quote.bookingId },
        {
          $set: {
            status: 'funded' as any,
            escrowTransactionId: transactionId,
            escrowAmount: tx.amount,
            quoteId: quote.id,
            updatedAt: now,
          },
        }
      );
    }

    // Update customer's escrowAmount
    await collections.users().updateOne(
      { id: quote.customerId },
      { $inc: { escrowAmount: tx.amount } }
    );

    // Send system message in the conversation
    const msgId = await getNextSequence('messageId');
    const systemMsg = {
      id: msgId,
      conversationId: quote.conversationId,
      senderId: 0,
      senderRole: 'system' as const,
      type: 'system' as const,
      content: `💰 Escrow funded — ₦${tx.amount.toLocaleString()} is held securely. Artisan can now begin work.`,
      status: 'sent' as const,
      createdAt: now,
    };
    await collections.messages().insertOne(systemMsg);

    // Update conversation
    await collections.conversations().updateOne(
      { id: quote.conversationId },
      {
        $set: {
          lastMessage: '💰 Escrow funded',
          lastMessageAt: now,
          updatedAt: now,
        },
      }
    );

    // Socket notification
    const io = (req.app as any).io;
    if (io) {
      io.to(`conversation:${quote.conversationId}`).emit('new_message', systemMsg);
      io.to(`user:${quote.artisanUserId}`).emit('escrow_funded', {
        quoteId: quote.id,
        amount: tx.amount,
        bookingId: quote.bookingId,
      });
      io.to(`user:${quote.customerId}`).emit('escrow_funded', {
        quoteId: quote.id,
        amount: tx.amount,
        bookingId: quote.bookingId,
      });
    }

    // Push notifications
    await notifyUser(
      quote.artisanUserId,
      '💰 Escrow Funded!',
      `₦${tx.amount.toLocaleString()} has been secured in escrow. You can start working!`,
      'escrow',
      { bookingId: quote.bookingId, quoteId: quote.id },
      io
    );
    await notifyUser(
      quote.customerId,
      '💰 Payment Secured',
      `₦${tx.amount.toLocaleString()} is held in escrow. The artisan can now begin work.`,
      'escrow',
      { bookingId: quote.bookingId, quoteId: quote.id },
      io
    );
  }
}

/**
 * POST /api/escrow/job-done
 * Artisan marks job as done → awaits customer approval
 * Delegates to state machine for auto-release timer & work proof handling
 */
export async function markJobDone(req: Request, res: Response) {
  try {
    const { bookingId, artisanUserId, workProofPhotos } = req.body;

    if (!bookingId || !artisanUserId) {
      return res.status(400).json({ success: false, message: 'bookingId and artisanUserId required' });
    }

    const io = (req.app as any).io;
    const result = await transitionToJobDone(
      Number(bookingId),
      Number(artisanUserId),
      workProofPhotos || [],
      io
    );

    if (!result.success) {
      return res.status(400).json(result);
    }

    return res.json(result);
  } catch (error) {
    console.error('Mark job done error:', error);
    return res.status(500).json({ success: false, message: 'Failed to mark job as done' });
  }
}

/**
 * POST /api/escrow/confirm-release
 * Customer confirms job completion → releases escrow funds to artisan
 * Delegates to state machine for commission, referral, milestone handling
 */
export async function confirmAndRelease(req: Request, res: Response) {
  try {
    const { bookingId, customerId, milestoneIndex } = req.body;

    if (!bookingId || !customerId) {
      return res.status(400).json({ success: false, message: 'bookingId and customerId required' });
    }

    const io = (req.app as any).io;
    const result = await releaseFunds(
      Number(bookingId),
      Number(customerId),
      io,
      milestoneIndex !== undefined ? Number(milestoneIndex) : undefined
    );

    if (!result.success) {
      return res.status(400).json(result);
    }

    return res.json(result);
  } catch (error) {
    console.error('Confirm and release error:', error);
    return res.status(500).json({ success: false, message: 'Failed to release funds' });
  }
}

/**
 * POST /api/escrow/revision
 * Customer requests artisan to fix issues before releasing payment
 */
export async function handleRequestRevision(req: Request, res: Response) {
  try {
    const { bookingId, customerId, reason } = req.body;

    if (!bookingId || !customerId || !reason) {
      return res.status(400).json({ success: false, message: 'bookingId, customerId, and reason required' });
    }

    const io = (req.app as any).io;
    const result = await requestRevision(Number(bookingId), Number(customerId), reason, io);

    if (!result.success) {
      return res.status(400).json(result);
    }

    return res.json(result);
  } catch (error) {
    console.error('Request revision error:', error);
    return res.status(500).json({ success: false, message: 'Failed to request revision' });
  }
}

/**
 * POST /api/escrow/milestone-release
 * Customer releases a specific milestone payment
 */
export async function handleMilestoneRelease(req: Request, res: Response) {
  try {
    const { bookingId, customerId, milestoneIndex } = req.body;

    if (!bookingId || !customerId || milestoneIndex === undefined) {
      return res.status(400).json({ success: false, message: 'bookingId, customerId, and milestoneIndex required' });
    }

    const io = (req.app as any).io;
    const result = await releaseFunds(Number(bookingId), Number(customerId), io, Number(milestoneIndex));

    if (!result.success) {
      return res.status(400).json(result);
    }

    return res.json(result);
  } catch (error) {
    console.error('Milestone release error:', error);
    return res.status(500).json({ success: false, message: 'Failed to release milestone' });
  }
}

/**
 * GET /api/escrow/quote-pdf/:quoteId
 * Download the generated PDF for a quote
 */
export async function downloadQuotePdf(req: Request, res: Response) {
  try {
    const quoteId = parseInt(Array.isArray(req.params.quoteId) ? req.params.quoteId[0] : req.params.quoteId);
    const quote = await collections.quotes().findOne({ id: quoteId });

    if (!quote) {
      return res.status(404).json({ success: false, message: 'Quote not found' });
    }
    if (!quote.pdfUrl) {
      return res.status(404).json({ success: false, message: 'PDF not yet generated for this quote' });
    }

    // Validate security hash when one is stored on the quote
    const { hash } = req.query;
    if (quote.securityHash && hash !== quote.securityHash) {
      return res.status(403).json({ success: false, message: 'Invalid security hash' });
    }

    const pdfPath = path.join(__dirname, '../../', quote.pdfUrl);
    if (!fs.existsSync(pdfPath)) {
      return res.status(404).json({ success: false, message: 'PDF file not found on disk' });
    }

    res.setHeader('Content-Type', 'application/pdf');
    res.setHeader('Content-Disposition', `inline; filename="quote-QT-${String(quoteId).padStart(6, '0')}.pdf"`);
    return res.sendFile(pdfPath);
  } catch (error) {
    console.error('Download quote PDF error:', error);
    return res.status(500).json({ success: false, message: 'Failed to download PDF' });
  }
}

/**
 * GET /api/escrow/status/:bookingId
 * Get escrow status for a booking
 */
export async function getEscrowStatus(req: Request, res: Response) {
  try {
    const bookingId = parseInt(Array.isArray(req.params.bookingId) ? req.params.bookingId[0] : req.params.bookingId);
    const booking = await collections.bookings().findOne({ id: bookingId });

    if (!booking) {
      return res.status(404).json({ success: false, message: 'Booking not found' });
    }

    const transactions = await collections.transactions()
      .find({ bookingId })
      .sort({ createdAt: -1 })
      .toArray();

    const quote = booking.quoteId
      ? await collections.quotes().findOne({ id: booking.quoteId })
      : null;

    return res.json({
      success: true,
      escrow: {
        bookingId,
        status: booking.status,
        escrowAmount: booking.escrowAmount,
        milestones: booking.milestones || null,
        currentMilestone: booking.currentMilestone,
        autoReleaseAt: booking.autoReleaseAt || null,
        quote: quote ? {
          laborCost: quote.laborCost,
          materialsCost: quote.materialsCost,
          totalCost: quote.totalCost,
          serviceFee: quote.serviceFee,
          grandTotal: quote.grandTotal,
          pdfUrl: quote.pdfUrl,
          securityHash: quote.securityHash,
        } : null,
        artisanPayout: booking.artisanPayout,
        platformCommission: booking.platformCommission,
        transactions,
      },
    });
  } catch (error) {
    console.error('Get escrow status error:', error);
    return res.status(500).json({ success: false, message: 'Failed to get escrow status' });
  }
}

/**
 * GET /api/escrow/dispute-summary/:bookingId
 * AI-generated dispute summary for admin review
 */
export async function getDisputeSummary(req: Request, res: Response) {
  try {
    const bookingId = parseInt(
      Array.isArray(req.params.bookingId) ? req.params.bookingId[0] : req.params.bookingId
    );
    const summary = await generateDisputeSummary(bookingId);
    return res.json({ success: true, summary });
  } catch (error) {
    console.error('Dispute summary error:', error);
    return res.status(500).json({ success: false, message: 'Failed to generate dispute summary' });
  }
}
