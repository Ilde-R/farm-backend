import {
  CanActivate,
  ExecutionContext,
  ForbiddenException,
  Injectable,
  ServiceUnavailableException,
} from '@nestjs/common';
import { timingSafeEqual } from 'crypto';
import type { Request } from 'express';
import { envs } from '../../../config';

@Injectable()
export class SuperadminGuard implements CanActivate {
  canActivate(context: ExecutionContext): boolean {
    const expectedKey = envs.superadminApiKey;
    if (!expectedKey) {
      throw new ServiceUnavailableException(
        'SUPERADMIN_API_KEY no está configurada en el servidor',
      );
    }

    const request = context.switchToHttp().getRequest<Request>();
    const rawHeader = request.headers['x-admin-key'];
    const providedKey = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

    if (!providedKey) {
      throw new ForbiddenException('Header x-admin-key requerido');
    }

    const expectedBuf = Buffer.from(expectedKey);
    const providedBuf = Buffer.from(providedKey);

    if (
      expectedBuf.length !== providedBuf.length ||
      !timingSafeEqual(expectedBuf, providedBuf)
    ) {
      throw new ForbiddenException('x-admin-key inválido');
    }

    return true;
  }
}
