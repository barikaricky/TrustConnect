import { Request, Response } from 'express';
import { getNextSequence, collections, Transaction } from '../database/connection';
import { checkKycForWithdrawal } from '../services/escrowStateMachine';
import { initializePaystackTransaction, verifyPaystackTransaction } from '../services/paystack.service';

/**
 * Wallet Controller
 * Module 4: Artisan Wallet & Withdrawal System
 * - View wallet balance
 * - Transaction history
 * - Withdrawal to bank account
 */

/**
 * GET /api/wallet/balance/:userId
 * Get wallet balance for a user
 */
export async function getWalletBalance(req: Request, res: Response) {
  try {
    const userId = parseInt(Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId);
    const user = await collections.users().findOne({ id: userId });

    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    // Get pending escrow amount
    const pendingTransactions = await collections.transactions()
      .find({ fromUserId: userId, status: 'held_in_escrow' })
      .toArray();
    const pendingEscrow = pendingTransactions.reduce((sum, t) => sum + t.amount, 0);

    // Get total earnings (all completed releases to this user)
    const earnings = await collections.transactions()
      .find({ toUserId: userId, type: 'escrow_release', status: 'completed' })
      .toArray();
    const totalEarnings = earnings.reduce((sum, t) => sum + t.amount, 0);

    // Get total withdrawals
    const withdrawals = await collections.transactions()
      .find({ fromUserId: userId, type: 'withdrawal', status: 'completed' })
      .toArray();
    const totalWithdrawals = withdrawals.reduce((sum, t) => sum + t.amount, 0);

    return res.json({
      success: true,
      wallet: {
        balance: user.walletBalance || 0,
        escrowHeld: user.escrowAmount || 0,
        pendingEscrow,
        totalEarnings,
        totalWithdrawals,
        availableForWithdrawal: user.walletBalance || 0,
      },
    });
  } catch (error) {
    console.error('Get wallet balance error:', error);
    return res.status(500).json({ success: false, message: 'Failed to get balance' });
  }
}

/**
 * GET /api/wallet/transactions/:userId
 * Get transaction history for a user
 */
export async function getTransactionHistory(req: Request, res: Response) {
  try {
    const userId = parseInt(Array.isArray(req.params.userId) ? req.params.userId[0] : req.params.userId);
    const { type, page = '1', limit = '20' } = req.query;

    const filter: any = {
      $or: [{ fromUserId: userId }, { toUserId: userId }],
    };
    if (type) filter.type = type;

    const skip = (parseInt(page as string) - 1) * parseInt(limit as string);

    const transactions = await collections.transactions()
      .find(filter)
      .sort({ createdAt: -1 })
      .skip(skip)
      .limit(parseInt(limit as string))
      .toArray();

    const total = await collections.transactions().countDocuments(filter);

    // Enrich with direction info
    const enriched = transactions.map(tx => ({
      ...tx,
      direction: tx.toUserId === userId ? 'credit' : 'debit',
      displayAmount: tx.toUserId === userId ? `+₦${tx.amount.toLocaleString()}` : `-₦${tx.amount.toLocaleString()}`,
    }));

    return res.json({
      success: true,
      transactions: enriched,
      total,
      page: parseInt(page as string),
      totalPages: Math.ceil(total / parseInt(limit as string)),
    });
  } catch (error) {
    console.error('Get transaction history error:', error);
    return res.status(500).json({ success: false, message: 'Failed to get transactions' });
  }
}

/**
 * POST /api/wallet/withdraw
 * Request withdrawal to bank account
 */
export async function requestWithdrawal(req: Request, res: Response) {
  try {
    const { userId, amount, bankName, accountNumber, accountName } = req.body;

    if (!userId || !amount) {
      return res.status(400).json({ success: false, message: 'userId and amount are required' });
    }

    // KYC verification guard
    const kycCheck = await checkKycForWithdrawal(Number(userId));
    if (!kycCheck.allowed) {
      return res.status(403).json({ success: false, message: kycCheck.reason, code: 'KYC_REQUIRED' });
    }

    const user = await collections.users().findOne({ id: Number(userId) });
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const withdrawAmount = Number(amount);
    if (isNaN(withdrawAmount) || withdrawAmount <= 0) {
      return res.status(400).json({ success: false, message: 'Invalid withdrawal amount' });
    }

    if (withdrawAmount > (user.walletBalance || 0)) {
      return res.status(400).json({
        success: false,
        message: `Insufficient balance. Available: ₦${(user.walletBalance || 0).toLocaleString()}`,
      });
    }

    // Minimum withdrawal
    if (withdrawAmount < 500) {
      return res.status(400).json({ success: false, message: 'Minimum withdrawal is ₦500' });
    }

    // Get artisan bank details if not provided
    let bank = bankName;
    let acctNum = accountNumber;
    let acctName = accountName;

    if (!bank || !acctNum) {
      const profile = await collections.artisanProfiles().findOne({ userId: Number(userId) });
      if (profile) {
        bank = bank || profile.bankName;
        acctNum = acctNum || profile.accountNumber;
        acctName = acctName || profile.accountName;
      }
    }

    if (!bank || !acctNum) {
      return res.status(400).json({
        success: false,
        message: 'Bank details required. Please update your profile with bank information.',
      });
    }

    const now = new Date().toISOString();
    const txId = await getNextSequence('transactionId');
    const paymentRef = `TC-WD-${userId}-${Date.now()}`;

    // Create withdrawal transaction
    await collections.transactions().insertOne({
      id: txId,
      type: 'withdrawal',
      amount: withdrawAmount,
      fromUserId: Number(userId),
      paymentRef,
      status: 'pending', // In production, this would go through Paystack Transfer API
      metadata: {
        bankName: bank,
        accountNumber: acctNum,
        accountName: acctName,
      },
      createdAt: now,
      updatedAt: now,
    });

    // Deduct from wallet immediately (pending settlement)
    await collections.users().updateOne(
      { id: Number(userId) },
      { $inc: { walletBalance: -withdrawAmount } }
    );

    return res.json({
      success: true,
      message: 'Withdrawal request submitted',
      transaction: {
        id: txId,
        amount: withdrawAmount,
        bankName: bank,
        accountNumber: acctNum,
        accountName: acctName,
        status: 'pending',
        paymentRef,
      },
    });
  } catch (error) {
    console.error('Request withdrawal error:', error);
    return res.status(500).json({ success: false, message: 'Failed to process withdrawal' });
  }
}

/**
 * POST /api/wallet/fund
 * Initialize wallet top-up via Paystack
 */
export async function fundWallet(req: Request, res: Response) {
  try {
    const { userId, amount, email } = req.body;

    if (!userId || !amount) {
      return res.status(400).json({ success: false, message: 'userId and amount are required' });
    }

    const fundAmount = Number(amount);
    if (isNaN(fundAmount) || fundAmount < 100) {
      return res.status(400).json({ success: false, message: 'Minimum top-up amount is ₦100' });
    }

    const user = await collections.users().findOne({ id: Number(userId) });
    if (!user) {
      return res.status(404).json({ success: false, message: 'User not found' });
    }

    const authenticatedUserId = Number((req as any).user?.userId);
    if (!Number.isInteger(authenticatedUserId) || authenticatedUserId !== Number(userId)) {
      return res.status(403).json({ success: false, message: 'Unauthorized wallet funding request' });
    }

    if (!process.env.PAYSTACK_SECRET_KEY?.trim()) {
      return res.status(503).json({ success: false, message: 'Paystack is not configured' });
    }

    const now = new Date().toISOString();
    const txRef = `TC-FUND-${userId}-${Date.now()}`;
    const txId = await getNextSequence('transactionId');

    // Create pending transaction
    await collections.transactions().insertOne({
      id: txId,
      type: 'wallet_fund',
      amount: fundAmount,
      toUserId: Number(userId),
      paymentRef: txRef,
      status: 'pending',
      createdAt: now,
      updatedAt: now,
    });

    const customerEmail = email || user.email || `user${userId}@trustconnect.ng`;

    try {
      const paystack = await initializePaystackTransaction({
        email: customerEmail,
        amountNaira: fundAmount,
        reference: txRef,
        metadata: { userId: Number(userId), txId, type: 'wallet_fund' },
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

      return res.json({
        success: true,
        message: 'Paystack checkout initialized',
        paymentUrl: paystack.authorization_url,
        txRef: paystack.reference,
        transactionId: txId,
      });
    } catch (paystackError) {
      await collections.transactions().updateOne(
        { id: txId, status: 'pending' },
        { $set: { status: 'failed', updatedAt: new Date().toISOString() } }
      );
      console.error('Paystack wallet funding initialization failed:', paystackError);
      return res.status(502).json({ success: false, message: 'Could not initialize Paystack checkout' });
    }
  } catch (error) {
    console.error('Fund wallet error:', error);
    return res.status(500).json({ success: false, message: 'Failed to initialize funding' });
  }
}

export async function completeWalletFunding(
  transaction: Transaction,
  paystackTransactionId: number
): Promise<boolean> {
  if (transaction.type !== 'wallet_fund' || !transaction.toUserId) {
    return false;
  }

  if (transaction.status !== 'pending' && transaction.status !== 'completed') {
    return false;
  }

  const user = await collections.users().findOne({ id: transaction.toUserId });
  if (!user) {
    return false;
  }

  const creditResult = await collections.users().updateOne(
    { id: transaction.toUserId, walletFundingTransactionIds: { $ne: transaction.id } },
    {
      $inc: { walletBalance: transaction.amount },
      $addToSet: { walletFundingTransactionIds: transaction.id },
      $set: { updatedAt: new Date().toISOString() },
    }
  );

  if (creditResult.matchedCount === 0) {
    const currentUser = await collections.users().findOne({ id: transaction.toUserId });
    if (!currentUser?.walletFundingTransactionIds?.includes(transaction.id)) {
      return false;
    }
  }

  const transactionResult = await collections.transactions().updateOne(
    { id: transaction.id, type: 'wallet_fund', status: { $in: ['pending', 'completed'] } },
    {
      $set: {
        status: 'completed',
        paystackRef: transaction.paymentRef,
        paystackTransactionId,
        updatedAt: new Date().toISOString(),
      },
    }
  );
  if (transactionResult.matchedCount === 1) {
    return true;
  }

  const currentTransaction = await collections.transactions().findOne({ id: transaction.id });
  return currentTransaction?.status === 'completed';
}

/**
 * POST /api/wallet/verify-funding
 * Verify a wallet top-up directly with Paystack.
 */
export async function verifyFunding(req: Request, res: Response) {
  try {
    const reference = req.body.reference || req.body.tx_ref;

    if (typeof reference !== 'string' || !reference) {
      return res.status(400).json({ success: false, message: 'Transaction reference is required' });
    }

    const txn = await collections.transactions().findOne({
      paymentRef: reference,
      type: 'wallet_fund',
    });
    if (!txn) {
      return res.status(404).json({ success: false, message: 'Transaction not found' });
    }

    const authenticatedUserId = Number((req as any).user?.userId);
    if (!Number.isInteger(authenticatedUserId) || authenticatedUserId !== txn.toUserId) {
      return res.status(403).json({ success: false, message: 'Unauthorized wallet funding request' });
    }

    const payment = await verifyPaystackTransaction(reference);
    if (
      payment.reference !== reference ||
      payment.status !== 'success' ||
      payment.currency !== 'NGN' ||
      payment.amount !== Math.round(txn.amount * 100)
    ) {
      return res.status(400).json({ success: false, message: 'Paystack payment verification failed' });
    }

    if (!await completeWalletFunding(txn, payment.id)) {
      return res.status(409).json({ success: false, message: 'Wallet funding could not be completed' });
    }

    const updatedUser = txn.toUserId
      ? await collections.users().findOne({ id: txn.toUserId })
      : null;
    return res.json({
      success: true,
      message: 'Wallet funded successfully',
      amount: txn.amount,
      newBalance: updatedUser?.walletBalance || 0,
    });
  } catch (error) {
    console.error('Paystack wallet funding verification failed:', error);
    return res.status(502).json({ success: false, message: 'Failed to verify Paystack payment' });
  }
}
