// assert for the browser bundle (signal-exit requires it when it loads).
export default function assert(value, message) {
  if (!value) throw new Error(message || 'assertion failed');
}
