// `code` selects the message shown to the user.
export class SyncError extends Error {
  constructor(code) {
    super(code);
    this.code = code;
  }
}
