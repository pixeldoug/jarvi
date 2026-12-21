// No SDK constructors, connections or queues.
const noop = () => {};
export const io = () => ({ on: noop, off: noop, disconnect: noop });
export const usePostHog = () => undefined;
export const trackRegistrationCompleted = noop;
export const trackPixel = noop;
export const getFbCookies = () => ({});
export const generateEventId = () => '';
