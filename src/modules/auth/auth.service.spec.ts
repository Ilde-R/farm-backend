import { BadRequestException } from '@nestjs/common';
import { JwtService } from '@nestjs/jwt';
import { createHash } from 'crypto';

jest.mock('../email/email.service', () => ({
  EmailService: jest.fn(),
}));

import { PrismaService } from '../../prisma/prisma.service';
import { EmailService } from '../email/email.service';
import { SubscriptionsService } from '../subscriptions/subscriptions.service';
import { AuthService } from './auth.service';
import { AuthRepository } from './repositories/auth.repository';

describe('AuthService - password recovery', () => {
  let authRepository: {
    findForLogin: jest.Mock;
    invalidateAllUserSessions: jest.Mock;
  };
  let prisma: {
    passwordResetToken: {
      updateMany: jest.Mock;
      create: jest.Mock;
      findFirst: jest.Mock;
      update: jest.Mock;
    };
    credential: { update: jest.Mock };
    $transaction: jest.Mock;
  };
  let emailService: { sendPasswordResetCode: jest.Mock };
  let service: AuthService;

  beforeEach(() => {
    authRepository = {
      findForLogin: jest.fn(),
      invalidateAllUserSessions: jest.fn(),
    };
    const tx = {
      credential: { update: jest.fn() },
      passwordResetToken: { update: jest.fn() },
    };
    prisma = {
      passwordResetToken: {
        updateMany: jest.fn(),
        create: jest.fn(),
        findFirst: jest.fn(),
        update: jest.fn(),
      },
      credential: tx.credential,
      $transaction: jest.fn((cb: (t: typeof tx) => unknown) => cb(tx)),
    };
    emailService = { sendPasswordResetCode: jest.fn() };
    service = new AuthService(
      authRepository as unknown as AuthRepository,
      {} as JwtService,
      prisma as unknown as PrismaService,
      {} as SubscriptionsService,
      emailService as unknown as EmailService,
    );
  });

  it('devuelve respuesta genérica sin enviar correo si el email no existe', async () => {
    authRepository.findForLogin.mockResolvedValue(null);

    const res = await service.forgotPassword({ email: 'noexiste@correo.com' });

    expect(res.message).toContain('Si el correo está registrado');
    expect(emailService.sendPasswordResetCode).not.toHaveBeenCalled();
  });

  it('genera OTP de 6 dígitos, guarda hash SHA-256 y envía correo', async () => {
    authRepository.findForLogin.mockResolvedValue({
      id: 'user-1',
      email: 'ilde@gmail.com',
      username: 'ilde',
      credential: { password: 'old-hash' },
    });

    await service.forgotPassword({ email: 'ILDE@GMAIL.COM' });

    expect(prisma.passwordResetToken.updateMany).toHaveBeenCalled();
    expect(emailService.sendPasswordResetCode).toHaveBeenCalledWith(
      expect.objectContaining({
        to: 'ilde@gmail.com',
        username: 'ilde',
        code: expect.stringMatching(/^\d{6}$/),
        expiresInMinutes: 15,
      }),
    );

    const sentCode = emailService.sendPasswordResetCode.mock.calls[0][0].code;
    const expectedHash = createHash('sha256').update(sentCode).digest('hex');
    expect(prisma.passwordResetToken.create).toHaveBeenCalledWith({
      data: expect.objectContaining({
        userId: 'user-1',
        codeHash: expectedHash,
      }),
    });
  });

  it('rechaza código OTP incorrecto e incrementa attempts', async () => {
    authRepository.findForLogin.mockResolvedValue({
      id: 'user-1',
      email: 'ilde@gmail.com',
      credential: { password: 'old-hash' },
    });
    prisma.passwordResetToken.findFirst.mockResolvedValue({
      id: 'tok-1',
      codeHash: createHash('sha256').update('123456').digest('hex'),
      attempts: 0,
    });

    await expect(
      service.resetPassword({
        email: 'ilde@gmail.com',
        code: '999999',
        newPassword: 'NuevaClave123!',
      }),
    ).rejects.toThrow(BadRequestException);

    expect(prisma.passwordResetToken.update).toHaveBeenCalledWith({
      where: { id: 'tok-1' },
      data: { attempts: { increment: 1 } },
    });
  });

  it('restablece la contraseña, marca el OTP usado e invalida sesiones activas', async () => {
    authRepository.findForLogin.mockResolvedValue({
      id: 'user-1',
      email: 'ilde@gmail.com',
      credential: { password: 'old-hash' },
    });
    prisma.passwordResetToken.findFirst.mockResolvedValue({
      id: 'tok-1',
      codeHash: createHash('sha256').update('482910').digest('hex'),
      attempts: 0,
    });

    const res = await service.resetPassword({
      email: 'ilde@gmail.com',
      code: '482910',
      newPassword: 'NuevaClave123!',
    });

    expect(res).toEqual({ message: 'Contraseña restablecida correctamente' });
    expect(prisma.credential.update).toHaveBeenCalledWith({
      where: { userId: 'user-1' },
      data: { password: expect.stringMatching(/^\$2[aby]\$/) },
    });
    expect(authRepository.invalidateAllUserSessions).toHaveBeenCalledWith(
      'user-1',
    );
  });
});
