export function createCommandRegistry(groups) {
  const commands = new Map();
  for (const group of groups) {
    for (const method of group.methods) {
      if (commands.has(method)) throw new Error(`Duplicate host command: ${method}`);
      commands.set(method, (host, args) => group.handle(host, method, args));
    }
  }
  return commands;
}
