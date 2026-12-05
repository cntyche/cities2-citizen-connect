// Single updates remain supported; batches contain the same individual events.
export const streamEvents = update => update.type === 'batch' ? update.events : [update];
