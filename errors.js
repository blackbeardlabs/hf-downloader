function createHttpError(statusCode, message) {
  const error = new Error(message);
  error.statusCode = statusCode;
  return error;
}

function badRequest(message) {
  return createHttpError(400, message);
}

function notFound(message) {
  return createHttpError(404, message);
}

function upstreamFailure(message) {
  return createHttpError(502, message);
}

function serviceUnavailable(message) {
  return createHttpError(503, message);
}

function statusCodeFor(error) {
  for (const candidate of [error?.statusCode, error?.status]) {
    if (Number.isInteger(candidate) && candidate >= 400 && candidate <= 599) {
      return candidate;
    }
  }
  return 500;
}

function sendError(res, error) {
  const statusCode = statusCodeFor(error);
  const message = error && error.message ? error.message : 'Unexpected server error';
  res.status(statusCode).json({ error: message });
}

module.exports = {
  createHttpError,
  badRequest,
  notFound,
  upstreamFailure,
  serviceUnavailable,
  statusCodeFor,
  sendError
};
