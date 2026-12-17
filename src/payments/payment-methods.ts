import { PaymentMethod } from '@prisma/client';

/** Methods offered when registering a new payment, in UI order. */
export const NEW_PAYMENT_METHODS: readonly PaymentMethod[] = [
  PaymentMethod.CASH,
  PaymentMethod.YAPE,
  PaymentMethod.QR,
];

/** All persisted values remain queryable for historical reporting. */
export const REPORTABLE_PAYMENT_METHODS: readonly PaymentMethod[] =
  Object.values(PaymentMethod);
