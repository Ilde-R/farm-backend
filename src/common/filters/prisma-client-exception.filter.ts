import { ArgumentsHost, Catch, HttpStatus, Logger } from '@nestjs/common';
import { BaseExceptionFilter } from '@nestjs/core';
import { Prisma } from '@prisma/client';
import { Request, Response } from 'express';
import { envs } from '../../config';

@Catch(Prisma.PrismaClientKnownRequestError)
export class PrismaClientExceptionFilter extends BaseExceptionFilter {
  private readonly logger = new Logger(PrismaClientExceptionFilter.name);

  catch(exception: Prisma.PrismaClientKnownRequestError, host: ArgumentsHost) {
    this.logger.error(exception.code, exception.message);

    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();

    const debugDetails = envs.appDebug
      ? {
          timestamp: new Date().toISOString(),
          path: request.url,
          stack: exception.stack,
        }
      : {};

    switch (exception.code) {
      case 'P2002': {
        const status = HttpStatus.CONFLICT;
        response.status(status).json({
          statusCode: status,
          message:
            'Hay un conflicto con los datos proporcionados. Es posible que el registro ya exista.',
          ...debugDetails,
        });
        break;
      }
      case 'P2023': {
        const status = HttpStatus.BAD_REQUEST;
        response.status(status).json({
          statusCode: status,
          message: 'El identificador proporcionado no tiene un formato válido.',
          ...debugDetails,
        });
        break;
      }
      case 'P2025': {
        const status = HttpStatus.NOT_FOUND;
        response.status(status).json({
          statusCode: status,
          message: 'El registro solicitado no fue encontrado.',
          ...debugDetails,
        });
        break;
      }
      default:
        response.status(HttpStatus.INTERNAL_SERVER_ERROR).json({
          statusCode: HttpStatus.INTERNAL_SERVER_ERROR,
          message: envs.appDebug
            ? exception.message
            : 'Ocurrió un error interno en la base de datos.',
          ...(envs.appDebug ? { code: exception.code } : {}),
          ...debugDetails,
        });
        break;
    }
  }
}
