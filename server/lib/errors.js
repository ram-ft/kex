// Errors with an HTTP status. Only these have their message shown to clients;
// anything else becomes a generic 500 and is logged server-side.
export class HttpError extends Error {
  constructor(status, message, details) {
    super(message);
    this.status = status;
    this.details = details;
    this.expose = true;
  }
}

export const badRequest = (msg = 'Bad request', details) => new HttpError(400, msg, details);
export const unauthorized = (msg = 'Authentication required') => new HttpError(401, msg);
export const forbidden = (msg = 'You do not have permission to do that') => new HttpError(403, msg);
export const notFound = (msg = 'Not found') => new HttpError(404, msg);
export const conflict = (msg, details) => new HttpError(409, msg, details);
export const unprocessable = (msg = 'Validation failed', details) => new HttpError(422, msg, details);
export const tooMany = (msg = 'Too many requests. Try again later.') => new HttpError(429, msg);
