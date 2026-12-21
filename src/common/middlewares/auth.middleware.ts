import {
  Injectable,
  NestMiddleware,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { Request, Response, NextFunction } from 'express';

@Injectable()
export class AuthMiddleware implements NestMiddleware {
  constructor(private readonly jwtService: JwtService) {}

  async use(req: Request, res: Response, next: NextFunction) {
    const authHeader = req.headers['authorization'];

    if (!authHeader) {
      throw new UnauthorizedException('Authorization header is missing');
    }

    if (!authHeader.startsWith('Bearer ')) {
      throw new UnauthorizedException('Authorization header is invalid');
    }

    const token = authHeader.split(' ')[1];
    if (!token) {
      throw new UnauthorizedException('Token is missing');
    }

    // Token WAJIB diverifikasi, bukan cuma dicek ada: sebelumnya teks apa pun
    // setelah "Bearer " diloloskan, jadi seluruh endpoint tanpa @UseGuards
    // (AuthGuard) bisa diakses dengan token palsu. Dipakai AuthGuard juga,
    // jadi dua-duanya memakai secret yang sama dari JwtModule.
    try {
      (req as Request & { user?: unknown }).user =
        await this.jwtService.verifyAsync(token);
    } catch {
      throw new UnauthorizedException('Token is invalid or expired');
    }

    next();
  }
}
