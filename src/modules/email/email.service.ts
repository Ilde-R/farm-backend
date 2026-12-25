import { Injectable, Logger, ServiceUnavailableException } from '@nestjs/common';
import { envs } from '../../config';

@Injectable()
export class EmailService {
  private readonly logger = new Logger(EmailService.name);
  private readonly resendUrl = 'https://api.resend.com/emails';

  async sendPasswordResetCode(params: {
    to: string;
    username: string;
    code: string;
    expiresInMinutes: number;
  }): Promise<void> {
    const { to, username, code, expiresInMinutes } = params;
    const subject = 'Código de recuperación de contraseña — BioGestión';
    const text = [
      `Hola ${username},`,
      '',
      'Recibimos una solicitud para restablecer tu contraseña en BioGestión.',
      `Tu código de verificación es: ${code}`,
      '',
      `Este código vence en ${expiresInMinutes} minutos.`,
      'Si no solicitaste este cambio, puedes ignorar este correo.',
    ].join('\n');

    const html = `
      <div style="font-family: -apple-system, BlinkMacSystemFont, 'Segoe UI', Roboto, sans-serif; max-width: 480px; margin: 0 auto; padding: 24px; color: #111827;">
        <h2 style="margin: 0 0 12px; font-size: 20px; color: #0f172a;">Recuperación de contraseña</h2>
        <p style="margin: 0 0 16px; font-size: 14px; line-height: 1.5; color: #334155;">
          Hola <strong>${this.escapeHtml(username)}</strong>, recibimos una solicitud para restablecer tu contraseña en BioGestión.
        </p>
        <div style="background: #f1f5f9; border: 1px solid #cbd5e1; border-radius: 8px; padding: 16px; text-align: center; margin: 20px 0;">
          <span style="font-size: 28px; font-weight: 700; letter-spacing: 6px; color: #0f172a;">${code}</span>
        </div>
        <p style="margin: 0 0 8px; font-size: 13px; color: #475569;">
          Este código es válido por <strong>${expiresInMinutes} minutos</strong> y solo puede utilizarse una vez.
        </p>
        <p style="margin: 0; font-size: 12px; color: #64748b;">
          Si no solicitaste este cambio, puedes ignorar este correo de forma segura.
        </p>
      </div>
    `.trim();

    if (!envs.resendApiKey) {
      if (envs.nodeEnv === 'production') {
        this.logger.error('RESEND_API_KEY no configurada en producción');
        throw new ServiceUnavailableException(
          'El servicio de correo no está configurado en el servidor',
        );
      }

      this.logger.warn(
        `[DEV EMAIL] RESEND_API_KEY no configurada. Código OTP para ${to}: ${code} (vence en ${expiresInMinutes} min)`,
      );
      return;
    }

    const response = await fetch(this.resendUrl, {
      method: 'POST',
      headers: {
        Authorization: `Bearer ${envs.resendApiKey}`,
        'Content-Type': 'application/json',
      },
      body: JSON.stringify({
        from: envs.emailFrom,
        to: [to],
        subject,
        text,
        html,
      }),
    });

    if (!response.ok) {
      const errorBody = await response.text().catch(() => '');
      this.logger.error(
        `Error enviando correo con Resend (${response.status}): ${errorBody}`,
      );
      throw new ServiceUnavailableException(
        'No se pudo enviar el correo de recuperación. Intenta más tarde.',
      );
    }

    this.logger.log(`Correo de recuperación enviado a ${to}`);
  }

  private escapeHtml(value: string): string {
    return value
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }
}
