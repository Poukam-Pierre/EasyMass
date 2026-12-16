type OrderWithBeliever = { anonymous: boolean; orderByBeliever: { fullName: string } };

/** Requester name shown for a MassOrder marked `anonymous` — everywhere an
 * order's believer name reaches a parish/admin view or the printed
 * intentions list. Never applied to the payer's own payment receipt, which
 * always shows their real name regardless of any order's anonymous flag. */
export const ANONYMOUS_BELIEVER_NAME = 'Unknown';

/** Fields that would identify the believer behind an anonymous order —
 * contact details, and the believer id, which would let a reader match the
 * order to the same believer's named orders. */
const IDENTIFYING_BELIEVER_FIELDS = ['believerId', 'phone', 'email'] as const;

/** On every order flagged anonymous, replaces the believer's name with
 * ANONYMOUS_BELIEVER_NAME and strips everything else that identifies them
 * (see IDENTIFYING_BELIEVER_FIELDS), on the believer and on the order
 * itself, so it never even reaches the browser. The underlying Believer
 * record is untouched: the real payer stays known for payment, ledger and
 * receipt purposes. Shared by every query path that surfaces orders to a
 * parish/admin view or a printed/emailed intentions document. */
export function maskAnonymousOrders<T extends OrderWithBeliever>(orders: T[]): T[] {
  return orders.map((order) => {
    if (!order.anonymous) return order;

    const believer: Record<string, unknown> = {
      ...order.orderByBeliever,
      fullName: ANONYMOUS_BELIEVER_NAME,
    };
    const masked: Record<string, unknown> = { ...order, orderByBeliever: believer };
    for (const field of IDENTIFYING_BELIEVER_FIELDS) {
      delete believer[field];
      delete masked[field];
    }
    return masked as T;
  });
}
