import crypto from 'crypto';

export interface PaystackInitialization {
  authorization_url: string;
  access_code: string;
  reference: string;
}

export interface PaystackVerifiedTransaction {
  id: number;
  reference: string;
  amount: number;
  currency: string;
  status: string;
}

interface PaystackResponse<T> {
  status: boolean;
  message: string;
  data: T;
}

function getSecretKey(): string {
  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!secretKey) {
    throw new Error('PAYSTACK_SECRET_KEY is not configured');
  }
  return secretKey;
}

export async function initializePaystackTransaction(input: {
  email: string;
  amountNaira: number;
  reference: string;
  metadata: Record<string, unknown>;
}): Promise<PaystackInitialization> {
  const callbackUrl = process.env.PAYSTACK_CALLBACK_URL?.trim();
  const response = await fetch('https://api.paystack.co/transaction/initialize', {
    method: 'POST',
    headers: {
      Authorization: `Bearer ${getSecretKey()}`,
      'Content-Type': 'application/json',
    },
    body: JSON.stringify({
      email: input.email,
      amount: Math.round(input.amountNaira * 100),
      currency: 'NGN',
      reference: input.reference,
      metadata: input.metadata,
      ...(callbackUrl ? { callback_url: callbackUrl } : {}),
    }),
    signal: AbortSignal.timeout(15000),
  });

  const result = await response.json() as PaystackResponse<PaystackInitialization>;
  if (!response.ok || !result.status || !result.data?.authorization_url) {
    throw new Error(result.message || `Paystack initialization failed (${response.status})`);
  }

  return result.data;
}

export async function verifyPaystackTransaction(
  reference: string
): Promise<PaystackVerifiedTransaction> {
  const response = await fetch(
    `https://api.paystack.co/transaction/verify/${encodeURIComponent(reference)}`,
    {
      headers: { Authorization: `Bearer ${getSecretKey()}` },
      signal: AbortSignal.timeout(15000),
    }
  );

  const result = await response.json() as PaystackResponse<PaystackVerifiedTransaction>;
  if (!response.ok || !result.status || !result.data) {
    throw new Error(result.message || `Paystack verification failed (${response.status})`);
  }

  return result.data;
}

export function isValidPaystackSignature(rawBody: Buffer, signature: string | undefined): boolean {
  const secretKey = process.env.PAYSTACK_SECRET_KEY?.trim();
  if (!secretKey || !signature || !/^[a-f0-9]{128}$/i.test(signature)) {
    return false;
  }

  const expected = crypto.createHmac('sha512', secretKey).update(rawBody).digest();
  const received = Buffer.from(signature, 'hex');
  return received.length === expected.length && crypto.timingSafeEqual(expected, received);
}
