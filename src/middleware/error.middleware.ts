import { Request, Response, NextFunction } from 'express';
import { AppError } from '../shared/errors/index.js';
import { logger } from '../config/logger.js';
import { ENV } from '../config/env.js';

export function errorHandler(err: any, req: Request, res: Response, _next: NextFunction) {
  if (res.headersSent) {
    return _next(err);
  }

  // 1. Normalize Status Code: Must be a valid HTTP status between 400 and 599
  let statusCode = 500;
  if (typeof err.statusCode === 'number' && err.statusCode >= 400 && err.statusCode <= 599) {
    statusCode = err.statusCode;
  } else if (typeof err.status === 'number' && err.status >= 400 && err.status <= 599) {
    statusCode = err.status;
  }

  let message = err.message || 'An unexpected internal server error occurred.';

  // 2. Multer File Upload Errors (size, field count, unexpected file)
  if (err.name === 'MulterError') {
    statusCode = 400;
    message = err.code === 'LIMIT_FILE_SIZE'
      ? 'Uploaded file exceeds maximum allowed size.'
      : 'Invalid file upload request.';
  }

  // 3. Mongoose CastError (Invalid ID / malformed resource identifier)
  if (err.name === 'CastError') {
    statusCode = 400;
    message = 'Invalid resource identifier format.';
  }

  // 4. Mongoose Duplicate Key Error (11000)
  if (err.code === 11000) {
    statusCode = 409;
    const field = Object.keys(err.keyValue || {})[0] || 'Record';
    message = `${field} already exists. Please use a unique value.`;
  }

  // 5. Mongoose ValidationError
  if (err.name === 'ValidationError') {
    statusCode = 400;
    const errors = Object.values(err.errors || {}).map((e: any) => e.message);
    message = `Validation failed: ${errors.join(', ')}`;
  }

  // 6. JWT Errors
  if (err.name === 'JsonWebTokenError') {
    statusCode = 401;
    message = 'Invalid authentication token. Please log in again.';
  }
  if (err.name === 'TokenExpiredError') {
    statusCode = 401;
    message = 'Authentication session has expired. Please log in again.';
  }

  // 7. JSON Syntax Error in request body
  if (err instanceof SyntaxError && 'body' in err) {
    statusCode = 400;
    message = 'Malformed JSON payload in request body.';
  }

  // 8. Fallback sanity check: Never allow 200 or out-of-range status codes in error response
  if (statusCode < 400 || statusCode > 599) {
    statusCode = 500;
  }

  logger.error(`[${req.method} ${req.originalUrl}] Status ${statusCode}: ${message}`);
  if (statusCode === 500 && err.stack) {
    logger.error(err.stack);
  }

  const clientMessage = statusCode === 500 ? 'An unexpected internal server error occurred.' : message;

  return res.status(statusCode).json({
    success: false,
    statusCode,
    message: clientMessage,
    ...(statusCode < 500 && err.details ? { details: err.details } : {}),
  });
}

export default errorHandler;
