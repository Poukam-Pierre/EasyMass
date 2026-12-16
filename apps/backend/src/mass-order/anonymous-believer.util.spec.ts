import { ANONYMOUS_BELIEVER_NAME, maskAnonymousOrders } from './anonymous-believer.util';

describe('maskAnonymousOrders', () => {
  const believer = {
    believerId: 'b1',
    fullName: 'Jean Mballa',
    phone: '+237690000000',
    email: 'jean@example.com',
  };
  const order = (anonymous: boolean) => ({
    massOrderId: anonymous ? 'anon' : 'named',
    intension: 'For my family',
    anonymous,
    believerId: 'b1',
    orderByBeliever: { ...believer },
  });

  it('leaves a named order untouched', () => {
    const named = order(false);
    expect(maskAnonymousOrders([named])[0]).toEqual(named);
  });

  it('keeps only the masked name of an anonymous believer', () => {
    const [masked] = maskAnonymousOrders([order(true)]);
    expect(masked.orderByBeliever).toEqual({ fullName: ANONYMOUS_BELIEVER_NAME });
    // No believer id on the order either, so it can't be matched to the
    // same believer's named orders.
    expect(masked).not.toHaveProperty('believerId');
    expect(masked).toMatchObject({ massOrderId: 'anon', intension: 'For my family' });
  });

  it('does not change the original objects', () => {
    const anonymous = order(true);
    maskAnonymousOrders([anonymous]);
    expect(anonymous.orderByBeliever).toEqual(believer);
    expect(anonymous.believerId).toBe('b1');
  });
});
