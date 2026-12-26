import {
  BadRequestException,
  ConflictException,
  Injectable,
  UnauthorizedException,
} from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import * as bcrypt from 'bcrypt';
import { createHash, randomBytes, randomInt, timingSafeEqual } from 'crypto';
import { RegisterDto } from './dto/register.dto';
import { AuthRepository } from './repositories/auth.repository';
import { LoginDto } from './dto/login.dto';
import { RefreshTokenDto } from './dto/refresh-token.dto';
import { ForgotPasswordDto } from './dto/forgot-password.dto';
import { ResetPasswordDto } from './dto/reset-password.dto';
import { PrismaService } from '../../prisma/prisma.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { EmailService } from '../email/email.service';

const PASSWORD_RESET_EXPIRY_MINUTES = 15;
const PASSWORD_RESET_MAX_ATTEMPTS = 5;

@Injectable()
export class AuthService {
  constructor(
    private readonly authRepository: AuthRepository,
    private readonly jwtService: JwtService,
    private readonly prisma: PrismaService,
    private readonly subscriptionsService: SubscriptionsService,
    private readonly emailService: EmailService,
  ) {}

  async register(registerDto: RegisterDto) {
    const email = registerDto.email.trim().toLowerCase();
    const exist = await this.authRepository.findForLogin(email);

    if (exist) throw new ConflictException('El email ya está registrado');

    const salt = await bcrypt.genSalt();
    const { password, ...userData } = registerDto;
    const hash = await bcrypt.hash(password, salt);

    const tenant = await this.prisma.tenant.create({
      data: { name: registerDto.username.trim() },
    });
    await this.subscriptionsService.assignDefaultTrial(tenant.id);

    const user = await this.authRepository.register(
      {
        ...userData,
        username: registerDto.username.trim(),
        email,
        tenant: { connect: { id: tenant.id } },
      },
      hash,
    );

    const refreshToken = randomBytes(64).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await this.authRepository.createSession(user.id, refreshToken, expiresAt);

    const payload = { sub: user.id, email: user.email, tenantId: tenant.id };
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      access_token: this.jwtService.sign(payload),
      refresh_token: refreshToken,
    };
  }

  async login(loginDto: LoginDto) {
    const user = await this.authRepository.findForLogin(
      loginDto.email.trim().toLowerCase(),
    );
    if (!user || !user.credential) {
      throw new UnauthorizedException('Credenciales inválidas');
    }

    const valid = await bcrypt.compare(
      loginDto.password,
      user.credential.password,
    );
    if (!valid) throw new UnauthorizedException('Credenciales inválidas');

    let tenantId = user.tenantId;
    if (!tenantId) {
      const tenant = await this.prisma.tenant.create({
        data: { name: user.username },
      });
      await this.subscriptionsService.assignDefaultTrial(tenant.id);
      await this.prisma.user.update({
        where: { id: user.id },
        data: { tenantId: tenant.id },
      });
      tenantId = tenant.id;
    }

    const refreshToken = randomBytes(64).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);

    await this.authRepository.createSession(user.id, refreshToken, expiresAt);

    const payload = {
      sub: user.id,
      email: user.email,
      tenantId,
    };
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      access_token: this.jwtService.sign(payload),
      refresh_token: refreshToken,
    };
  }

  async refresh(refreshToken: RefreshTokenDto) {
    const session = await this.authRepository.findSession(
      refreshToken.refreshToken,
    );

    if (
      !session ||
      !session.isActive ||
      (session.expiresAt && session.expiresAt < new Date())
    ) {
      throw new UnauthorizedException('Token de refresco inválido');
    }

    await this.authRepository.invalidateSession(refreshToken.refreshToken);

    const user = await this.prisma.user.findUnique({
      where: { id: session.userId },
    });
    if (!user) throw new UnauthorizedException('Usuario no encontrado');

    let tenantId = user.tenantId;
    if (!tenantId) {
      const tenant = await this.prisma.tenant.create({
        data: { name: user.username },
      });
      await this.subscriptionsService.assignDefaultTrial(tenant.id);
      await this.prisma.user.update({
        where: { id: user.id },
        data: { tenantId: tenant.id },
      });
      tenantId = tenant.id;
    }

    const newRefreshToken = randomBytes(64).toString('hex');
    const expiresAt = new Date(Date.now() + 7 * 24 * 60 * 60 * 1000);
    await this.authRepository.createSession(
      user.id,
      newRefreshToken,
      expiresAt,
    );

    const payload = {
      sub: user.id,
      email: user.email,
      tenantId,
    };
    return {
      access_token: this.jwtService.sign(payload),
      refresh_token: newRefreshToken,
    };
  }

  async logout(userId: string) {
    await this.authRepository.invalidateAllUserSessions(userId);
    return { message: 'Sesión cerrada correctamente' };
  }

  async forgotPassword(dto: ForgotPasswordDto) {
    const email = dto.email.trim().toLowerCase();
    const genericResponse = {
      message:
        'Si el correo está registrado, recibirás un código de recuperación.',
    };

    const user = await this.authRepository.findForLogin(email);
    if (!user || !user.credential) {
      return genericResponse;
    }

    const code = randomInt(100000, 1000000).toString();
    const codeHash = this.hashResetCode(code);
    const expiresAt = new Date(
      Date.now() + PASSWORD_RESET_EXPIRY_MINUTES * 60 * 1000,
    );

    await this.prisma.passwordResetToken.updateMany({
      where: { userId: user.id, usedAt: null },
      data: { usedAt: new Date() },
    });

    await this.prisma.passwordResetToken.create({
      data: {
        userId: user.id,
        codeHash,
        expiresAt,
      },
    });

    await this.emailService.sendPasswordResetCode({
      to: user.email,
      username: user.username,
      code,
      expiresInMinutes: PASSWORD_RESET_EXPIRY_MINUTES,
    });

    return genericResponse;
  }

  async resetPassword(dto: ResetPasswordDto) {
    const email = dto.email.trim().toLowerCase();
    const user = await this.authRepository.findForLogin(email);
    if (!user || !user.credential) {
      throw new BadRequestException('Código inválido o expirado');
    }

    const tokenRecord = await this.prisma.passwordResetToken.findFirst({
      where: {
        userId: user.id,
        usedAt: null,
        expiresAt: { gt: new Date() },
      },
      orderBy: { createdAt: 'desc' },
    });

    if (!tokenRecord || tokenRecord.attempts >= PASSWORD_RESET_MAX_ATTEMPTS) {
      throw new BadRequestException('Código inválido o expirado');
    }

    const providedHash = Buffer.from(this.hashResetCode(dto.code.trim()));
    const storedHash = Buffer.from(tokenRecord.codeHash);

    if (
      providedHash.length !== storedHash.length ||
      !timingSafeEqual(providedHash, storedHash)
    ) {
      await this.prisma.passwordResetToken.update({
        where: { id: tokenRecord.id },
        data: { attempts: { increment: 1 } },
      });
      throw new BadRequestException('Código inválido o expirado');
    }

    const salt = await bcrypt.genSalt();
    const newHash = await bcrypt.hash(dto.newPassword, salt);

    await this.prisma.$transaction(async (tx) => {
      await tx.credential.update({
        where: { userId: user.id },
        data: { password: newHash },
      });
      await tx.passwordResetToken.update({
        where: { id: tokenRecord.id },
        data: { usedAt: new Date() },
      });
    });

    await this.authRepository.invalidateAllUserSessions(user.id);

    return { message: 'Contraseña restablecida correctamente' };
  }

  private hashResetCode(code: string): string {
    return createHash('sha256').update(code).digest('hex');
  }
}
