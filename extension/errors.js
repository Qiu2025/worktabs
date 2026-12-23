// `code` names the message the user sees.
export class SyncError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
