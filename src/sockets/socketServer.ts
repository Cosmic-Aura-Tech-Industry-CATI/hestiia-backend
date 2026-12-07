import { Server as HttpServer } from 'http';
import { Server as SocketIOServer, Socket } from 'socket.io';
import jwt from 'jsonwebtoken';
import crypto from 'crypto';
import mongoose from 'mongoose';
import { logger } from '../config/logger.js';
import { ENV } from '../config/env.js';
import { JWT_ACCESS_SECRET, JWT_SECRET } from '../shared/config/utils.js';
import { isValidGuestId } from '../modules/wishlist/middleware/guestIdentity.middleware.js';
import { userRepository } from '../modules/users/user.repository.js';
import { Order } from '../modules/orders/order.model.js';
import { db } from '../shared/config/store.js';

let io: SocketIOServer | null = null;

const allowedSocketOrigins = [
  ENV.CLIENT_URL,
  ENV.ADMIN_URL,
  'http://localhost:3000',
  'http://localhost:3001',
  'https://hestiiarestaurant.com',
  'https://admin.hestiiarestaurant.com',
].filter(Boolean);

function extractSocketToken(socket: Socket): string | undefined {
  const authToken = socket.handshake.auth?.token;
  if (typeof authToken === 'string' && authToken.trim()) {
    return authToken.replace(/^Bearer\s+/i, '').trim();
  }
  const authHeader = socket.handshake.headers?.authorization;
  if (typeof authHeader === 'string') {
    const match = authHeader.match(/^Bearer\s+(.+)$/i);
    if (match) return match[1].trim();
  }
  const cookieHeader = socket.handshake.headers?.cookie;
  if (typeof cookieHeader === 'string') {
    for (const part of cookieHeader.split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === 'accessToken' || k === 'admin_token') {
        return decodeURIComponent(v.join('='));
      }
    }
  }
  return undefined;
}

function extractSocketGuestId(socket: Socket): string | undefined {
  const headerGuest = socket.handshake.headers?.['x-guest-id'];
  if (typeof headerGuest === 'string' && isValidGuestId(headerGuest)) {
    return headerGuest.trim().toLowerCase();
  }
  const cookieHeader = socket.handshake.headers?.cookie;
  if (typeof cookieHeader === 'string') {
    for (const part of cookieHeader.split(';')) {
      const [k, ...v] = part.trim().split('=');
      if (k === 'hestiia_guest_id') {
        const val = decodeURIComponent(v.join('=')).trim();
        if (isValidGuestId(val)) return val.toLowerCase();
      }
    }
  }
  return undefined;
}

export function generateOrderAccessToken(orderNumber: string): string {
  return crypto.createHmac('sha256', JWT_SECRET).update(`order:${orderNumber.trim()}`).digest('hex');
}

export function verifyOrderAccessToken(orderNumber: string, token?: string): boolean {
  if (!token || typeof token !== 'string') return false;
  const expected = generateOrderAccessToken(orderNumber);
  const a = Buffer.from(expected, 'utf8');
  const b = Buffer.from(token.trim(), 'utf8');
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

export function initializeSockets(server: HttpServer): SocketIOServer {
  io = new SocketIOServer(server, {
    cors: {
      origin: (origin, callback) => {
        if (!origin) return callback(null, true);
        const isLocalDev =
          ENV.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/i.test(origin);
        if (allowedSocketOrigins.includes(origin) || isLocalDev) {
          return callback(null, true);
        }
        return callback(new Error('Origin not permitted by Socket.IO CORS policy'));
      },
      credentials: true,
      methods: ['GET', 'POST'],
    },
  });

  // Authenticate JWT if supplied in handshake and verify active status + tokenVersion
  io.use(async (socket, next) => {
    const token = extractSocketToken(socket);
    if (token) {
      let decoded: any = null;
      try {
        decoded = jwt.verify(token, JWT_ACCESS_SECRET);
      } catch {
        try {
          decoded = jwt.verify(token, JWT_SECRET);
        } catch {
          decoded = null;
        }
      }

      if (decoded?.id) {
        let verifiedUser: any = null;
        if (mongoose.connection.readyState === 1) {
          try {
            const dbUser = await userRepository.findAuthLeanById(decoded.id);
            if (dbUser) {
              verifiedUser = {
                id: String(dbUser._id),
                name: dbUser.name,
                email: dbUser.email,
                username: dbUser.username,
                role: dbUser.role,
                status: dbUser.status,
                tokenVersion: dbUser.tokenVersion || 0,
              };
            }
          } catch {
            verifiedUser = null;
          }
        } else {
          const storeUser = db.getState().users.find((u) => u.id === decoded.id);
          if (storeUser) {
            verifiedUser = {
              id: storeUser.id,
              name: storeUser.name,
              email: storeUser.email,
              username: storeUser.username,
              role: (storeUser.role || '').toUpperCase() === 'STAFF' ? 'STAFF' : 'ADMIN',
              status: storeUser.active ? 'ACTIVE' : 'INACTIVE',
              tokenVersion: storeUser.tokenVersion || 0,
            };
          }
        }

        if (
          verifiedUser &&
          verifiedUser.status !== 'INACTIVE' &&
          (decoded.tokenVersion ?? 0) === (verifiedUser.tokenVersion || 0)
        ) {
          (socket as any).user = {
            id: verifiedUser.id,
            name: verifiedUser.name,
            email: verifiedUser.email,
            username: verifiedUser.username,
            role: verifiedUser.role,
          };
        }
      }
    }
    (socket as any).guestId = extractSocketGuestId(socket);
    next();
  });

  io.on('connection', (socket) => {
    logger.info(`[Socket.IO] Client connected: ${socket.id}`);
    let failedJoinAttempts = 0;
    let joinWindowStart = Date.now();

    const recordFailedJoin = (roomName: string, message: string) => {
      const now = Date.now();
      if (now - joinWindowStart > 60_000) {
        failedJoinAttempts = 0;
        joinWindowStart = now;
      }
      failedJoinAttempts += 1;
      socket.emit('room:error', { room: roomName, message });
      if (failedJoinAttempts >= 5) {
        socket.emit('room:error', { room: roomName, message: 'Too many unauthorized room join attempts. Disconnecting.' });
        socket.disconnect(true);
      }
    };

    socket.on('join:room', async (payload: string | { room: string; token?: string; phone?: string }) => {
      const room = typeof payload === 'string' ? payload : payload?.room;
      const orderToken = typeof payload === 'object' ? payload?.token : undefined;
      const phone = typeof payload === 'object' ? payload?.phone : undefined;

      if (!room || typeof room !== 'string') return;
      const cleanRoom = room.trim();
      const user = (socket as any).user;
      const userRole = (user?.role || '').toUpperCase();
      const isAdmin = userRole === 'ADMIN' || userRole === 'SUPERADMIN' || userRole === 'MANAGER';
      const isStaff = isAdmin || userRole === 'STAFF';

      // 1. Admin-only rooms (payments ledger, overview, bookings)
      if (cleanRoom === 'room:admin:payments' || cleanRoom === 'room:admin:overview') {
        if (!isAdmin) {
          socket.emit('room:error', { room: cleanRoom, message: 'Forbidden: Admin role required.' });
          return;
        }
        socket.join(cleanRoom);
        return;
      }

      // 2. Staff & Kitchen Operations rooms
      if (
        cleanRoom === 'room:kds:kitchen' ||
        cleanRoom === 'room:admin:orders' ||
        cleanRoom === 'room:admin:bookings' ||
        cleanRoom === 'room:admin:chat' ||
        cleanRoom === 'room:staff:notifications'
      ) {
        if (!isStaff) {
          socket.emit('room:error', { room: cleanRoom, message: 'Forbidden: Staff or Admin authentication required.' });
          return;
        }
        socket.join(cleanRoom);
        return;
      }

      // 3. Individual Order room (requires Staff/Admin, valid trackingToken, matching guestId, or matching phone)
      if (cleanRoom.startsWith('room:order:')) {
        const orderNumber = cleanRoom.slice('room:order:'.length).trim();
        if (!orderNumber) return;

        if (isStaff || verifyOrderAccessToken(orderNumber, orderToken)) {
          socket.join(cleanRoom);
          return;
        }

        const guestId = (socket as any).guestId;
        let authorized = false;
        let orderDoc: any = null;
        if (mongoose.connection.readyState === 1) {
          orderDoc = await Order.findOne({ orderNumber }).select('guestId customerPhone').lean().catch(() => null);
        }
        if (!orderDoc) {
          orderDoc = db.getState().orders.find((o) => o.orderNumber === orderNumber);
        }
        if (orderDoc) {
          if (guestId && (orderDoc as any).guestId === guestId) {
            authorized = true;
          } else if (phone && orderDoc.customerPhone) {
            const cleanInputPhone = String(phone).replace(/\D/g, '');
            const cleanOrderPhone = String(orderDoc.customerPhone).replace(/\D/g, '');
            const tailInput = cleanInputPhone.slice(-10);
            const tailOrder = cleanOrderPhone.slice(-10);
            if (tailInput.length === 10 && tailOrder.length >= 10 && tailInput === tailOrder) {
              authorized = true;
            }
          }
        }

        if (!authorized) {
          recordFailedJoin(cleanRoom, 'Unauthorized: Valid order proof required.');
          return;
        }
        socket.join(cleanRoom);
        return;
      }

      // 4. Customer personal notification room
      if (cleanRoom.startsWith('user:') && user?.id && cleanRoom === `user:${user.id}`) {
        socket.join(cleanRoom);
        return;
      }

      recordFailedJoin(cleanRoom, 'Forbidden: Unrecognized or unauthorized room.');
    });

    socket.on('disconnect', () => {
      logger.info(`[Socket.IO] Client disconnected: ${socket.id}`);
    });
  });

  return io;
}

export function getIO(): SocketIOServer | null {
  return io;
}

export function broadcast(room: string | string[], event: string, data: any) {
  if (io) {
    io.to(room).emit(event, data);
  }
}
