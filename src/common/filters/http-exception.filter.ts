import {
  ExceptionFilter,
  Catch,
  ArgumentsHost,
  HttpException,
} from '@nestjs/common';
import { Request, Response } from 'express';
import { envs } from '../../config';

@Catch(HttpException)
export class HttpExceptionFilter implements ExceptionFilter {
  catch(exception: HttpException, host: ArgumentsHost) {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request>();
    const status = exception.getStatus();

    const exceptionResponse = exception.getResponse();
    const basePayload =
      typeof exceptionResponse === 'object'
        ? exceptionResponse
        : { message: exceptionResponse };

    if (!envs.appDebug) {
      response.status(status).json({
        statusCode: status,
        ...basePayload,
      });
      return;
    }

    response.status(status).json({
      statusCode: status,
      ...basePayload,
      timestamp: new Date().toISOString(),
      path: request.url,
      stack: exception.stack,
    });
  }
}
