import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { envs } from '../../config';

@Catch()
export class AllExceptionsFilter implements ExceptionFilter {
  private readonly logger = new Logger(AllExceptionsFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const message =
      exception instanceof Error ? exception.message : String(exception);
    const stack = exception instanceof Error ? exception.stack : undefined;

    if (host.getType() !== 'http') {
      // WebSocket u otro contexto: solo registramos en el log del servidor.
      this.logger.error(`${host.getType()} - ${message}`, stack);
      return;
    }

    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const status =
      exception instanceof HttpException
        ? exception.getStatus()
        : HttpStatus.INTERNAL_SERVER_ERROR;

    if (status >= 500) {
      this.logger.error(
        `${request.method} ${request.url} - ${message}`,
        stack,
      );
    }

    if (!envs.appDebug) {
      response.status(status).json({
        statusCode: status,
        message:
          exception instanceof HttpException
            ? exception.message
            : 'Ocurrió un error interno en el servidor.',
      });
      return;
    }

    response.status(status).json({
      statusCode: status,
      message,
      error: exception instanceof Error ? exception.name : undefined,
      timestamp: new Date().toISOString(),
      path: request.url,
      stack,
    });
  }
}
