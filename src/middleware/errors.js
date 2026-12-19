export class HttpError extends Error {
  constructor(status, code) {
    super(code);
    this.status = status;
    this.code = code;
  }
}

export function handleError(error, req, res, next) {
  if (res.headersSent) return res.destroy();
  const { status, code } = error instanceof HttpError
    ? error
    : new HttpError(500, 'INTERNAL_ERROR');
  res.locals.errorCode = code;
  res.status(status).json({ requestId: res.locals.requestId, error: { code } });
}
