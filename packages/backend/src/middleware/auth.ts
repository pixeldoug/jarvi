import { Request, Response, NextFunction } from 'express';
import jwt from 'jsonwebtoken';
import { applyUserLocale } from './locale';
import { sendError } from '../i18n/http';

// Extend Request interface to include user
declare global {
  namespace Express {
    interface Request {
      user?: {
        id: string;
        email: string;
        name: string;
      };
    }
  }
}

const JWT_SECRET = process.env.JWT_SECRET;

if (!JWT_SECRET) {
  throw new Error('JWT_SECRET environment variable is required');
}

export const authenticateToken = (
  req: Request,
  res: Response,
  next: NextFunction
): void => {
  const authHeader = req.headers['authorization'];
  const token = authHeader && authHeader.split(' ')[1]; // Bearer TOKEN

  if (!token) {
    sendError(res, req, 401, 'ACCESS_TOKEN_REQUIRED', 'errors.accessTokenRequired');
    return;
  }


  try {
    const decoded = jwt.verify(token, JWT_SECRET) as {
      id: string;
      email: string;
      name: string;
    };

    req.user = decoded;
  } catch (error) {
    sendError(res, req, 403, 'INVALID_TOKEN', 'errors.invalidToken');
    return;
  }

  // users.locale wins over Accept-Language when the client did not send
  // X-Jarvi-Locale (middleware/locale.ts). No DB read when the header is there.
  if (req.localeSource === 'header') {
    next();
    return;
  }
  applyUserLocale(req, req.user.id)
    .catch(() => undefined)
    .then(() => next());
};

export const generateToken = (user: {
  id: string;
  email: string;
  name: string;
}): string => {
  return jwt.sign(user, JWT_SECRET, { expiresIn: '7d' });
};
