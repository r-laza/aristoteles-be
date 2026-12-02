import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { Prisma } from '@prisma/client';
import type { Request, Response } from 'express';

type PaymentRequest = Request & { user?: { id?: number } };

function responseCode(exception: HttpException) {
  const response = exception.getResponse();
  if (response && typeof response === 'object' && 'code' in response) {
    const code = (response as { code?: unknown }).code;
    if (typeof code === 'string') return code;
  }
  return undefined;
}

function safeStack(exception: unknown) {
  if (!(exception instanceof Error) || !exception.stack) return undefined;
  const frames = exception.stack
    .split('\n')
    .slice(1)
    .filter((line) => line.trimStart().startsWith('at '));
  return [exception.constructor.name, ...frames].join('\n');
}

@Catch()
export class PaymentExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger(PaymentExceptionFilter.name);

  catch(exception: unknown, host: ArgumentsHost) {
    const context = host.switchToHttp();
    const request = context.getRequest<PaymentRequest>();
    const response = context.getResponse<Response>();
    const httpException = exception instanceof HttpException ? exception : null;
    const prismaException =
      exception instanceof Prisma.PrismaClientKnownRequestError
        ? exception
        : null;
    const status = httpException
      ? httpException.getStatus()
      : prismaException?.code === 'P2002' || prismaException?.code === 'P2034'
        ? HttpStatus.CONFLICT
        : HttpStatus.INTERNAL_SERVER_ERROR;
    const code =
      (httpException && responseCode(httpException)) ||
      (prismaException?.code === 'P2002'
        ? 'PAYMENT_DUPLICATE'
        : prismaException?.code === 'P2034'
          ? 'PAYMENT_RETRY_REQUIRED'
          : prismaException?.code === 'P2022'
            ? 'PAYMENT_SCHEMA_MISMATCH'
            : httpException?.getStatus() === HttpStatus.NOT_FOUND
              ? 'PAYMENT_ENROLLMENT_NOT_FOUND'
              : httpException?.getStatus() === HttpStatus.BAD_REQUEST
                ? 'PAYMENT_INVALID_REQUEST'
                : httpException?.getStatus() === HttpStatus.CONFLICT
                  ? 'PAYMENT_CONFLICT'
                  : 'PAYMENT_INTERNAL_ERROR');
    const enrollmentId = request.params?.id;
    const body = request.body as { cycleId?: unknown } | undefined;

    this.logger.error(
      JSON.stringify({
        event: 'payment_registration_failed',
        endpoint: `${request.method} ${request.route?.path ?? request.path}`,
        status,
        errorType:
          exception instanceof Error
            ? exception.constructor.name
            : typeof exception,
        prismaCode: prismaException?.code,
        code,
        enrollmentId:
          typeof enrollmentId === 'string' && /^\d+$/.test(enrollmentId)
            ? Number(enrollmentId)
            : undefined,
        cycleId:
          typeof body?.cycleId === 'number' && Number.isSafeInteger(body.cycleId)
            ? body.cycleId
            : undefined,
        administratorId: request.user?.id,
        stack: safeStack(exception),
      }),
    );

    response.status(status).json({
      statusCode: status,
      code,
      message:
        status >= 500
          ? 'Payment registration failed'
          : httpException?.message || 'Payment registration failed',
    });
  }
}
