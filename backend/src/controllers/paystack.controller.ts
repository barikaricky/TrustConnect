import { Request, Response } from 'express';
import { collections } from '../database/connection';
import {
  isValidPaystackSignature,
  verifyPaystackTransaction,
} from '../services/paystack.service';
import { completeWalletFunding } from './wallet.controller';
import { processSuccessfulPayment } from './escrow.controller';

async function settlePaystackReference(reference: string, req: Request): Promise<boolean> {
  const transaction = await collections.transactions().findOne({ paymentRef: reference });
  if (!transaction || !['wallet_fund', 'escrow_fund'].includes(transaction.type)) {
    return false;
  }

  const payment = await verifyPaystackTransaction(reference);
  if (
    payment.reference !== reference ||
    payment.status !== 'success' ||
    payment.currency !== 'NGN' ||
    payment.amount !== Math.round(transaction.amount * 100)
  ) {
    if (payment.status === 'failed' || payment.status === 'abandoned') {
      await collections.transactions().updateOne(
        { id: transaction.id, status: 'pending' },
        { $set: { status: 'failed', updatedAt: new Date().toISOString() } }
      );
    }
    return false;
  }

  if (transaction.type === 'wallet_fund') {
    return completeWalletFunding(transaction, payment.id);
  }

  if (transaction.status === 'pending') {
    await processSuccessfulPayment(transaction.id, req);
  }

  const updated = await collections.transactions().findOne({ id: transaction.id });
  return updated?.status === 'held_in_escrow' || updated?.status === 'completed';
}

export async function paystackCallback(req: Request, res: Response) {
  const reference = typeof req.query.reference === 'string' ? req.query.reference : '';
  if (!reference) {
    return res.status(400).type('html').send('<h1>Payment reference is missing</h1>');
  }

  try {
    const settled = await settlePaystackReference(reference, req);
    if (!settled) {
      return res.status(400).type('html').send(
        '<h1>Payment could not be verified</h1><p>Return to TrustConnect and try refreshing your wallet.</p>'
      );
    }

    return res.status(200).type('html').send(
      '<h1>Payment verified</h1><p>Your TrustConnect payment was verified. You can return to the app.</p>'
    );
  } catch (error) {
    console.error('Paystack callback verification failed:', error);
    return res.status(502).type('html').send(
      '<h1>Payment verification is temporarily unavailable</h1><p>Please return to TrustConnect and try again.</p>'
    );
  }
}

export async function paystackWebhook(req: Request, res: Response) {
  const rawBody = (req as Request & { rawBody?: Buffer }).rawBody;
  const signature = req.get('x-paystack-signature');
  if (!rawBody || !isValidPaystackSignature(rawBody, signature)) {
    return res.status(401).json({ success: false, message: 'Invalid Paystack signature' });
  }

  if (req.body?.event !== 'charge.success') {
    return res.status(200).json({ received: true });
  }

  const reference = req.body?.data?.reference;
  if (typeof reference !== 'string' || !reference) {
    return res.status(400).json({ success: false, message: 'Payment reference is missing' });
  }

  try {
    await settlePaystackReference(reference, req);
    return res.status(200).json({ received: true });
  } catch (error) {
    console.error('Paystack webhook processing failed:', error);
    return res.status(500).json({ success: false, message: 'Webhook processing failed' });
  }
}
