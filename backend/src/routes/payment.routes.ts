import { Router } from 'express';
import { PaymentController } from '../controllers/payment.controller';
import { paystackCallback, paystackWebhook } from '../controllers/paystack.controller';

const router = Router();

router.get('/paystack/callback', paystackCallback);
router.post('/paystack/webhook', paystackWebhook);

/**
 * POST /api/payment/verify-account
 * Body: { bankName: string, accountNumber: string }
 * Returns: { success: true, accountName: string }
 */
router.post('/verify-account', PaymentController.verifyBankAccount);

export default router;
