export class StateError extends Error {
  constructor(code, message, details = {}) {
    super(message);
    this.name = "StateError";
    this.code = code;
    this.details = details;
  }
}
