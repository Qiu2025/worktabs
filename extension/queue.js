// Returns a function that runs the given tasks one at a time. A task that fails
// doesn't stop the ones after it.
export function oneAtATime() {
  let last = Promise.resolve();
  return (task) => {
    const result = last.then(task);
    last = result.catch(() => {});
    return result;
  };
}
