// Loaded into each Foundry process with --require. Windows has no SIGTERM, so
// the manager asks for a clean shutdown over the IPC channel instead.
const stop = () => {
  if (process.listenerCount('SIGTERM')) process.emit('SIGTERM', 'SIGTERM');
  else if (process.listenerCount('SIGINT')) process.emit('SIGINT', 'SIGINT');
  else process.exit(0);
};
process.on('message', (m) => { if (m === 'fvm:stop') stop(); });
// The manager is gone, so nothing else would end a Foundry that does not finish closing.
process.on('disconnect', () => {
  setTimeout(() => process.exit(0), 10000).unref();
  stop();
});
process.channel?.unref();
