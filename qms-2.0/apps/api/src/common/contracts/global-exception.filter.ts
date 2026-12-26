import {
  ArgumentsHost,
  Catch,
  ExceptionFilter,
  HttpException,
  HttpStatus,
} from '@nestjs/common';
import type { Response } from 'express';
import { toErrorResponse } from './error-response.js';
import { ControlledValidationException } from './controlled-validation.exception.js';
import { requestTraceId } from './request-trace.js';
import { PLATFORM_ERROR_CODES, PLATFORM_ERROR_MESSAGES, type PlatformErrorCode } from './platform-error.js';

function safeErrorCode(exception: HttpException): PlatformErrorCode | undefined {
  const payload = exception.getResponse();
  if (
    typeof payload === 'object' &&
    payload !== null &&
    'code' in payload &&
    typeof payload.code === 'string' &&
    PLATFORM_ERROR_CODES.includes(payload.code as PlatformErrorCode)
  ) {
    return payload.code as PlatformErrorCode;
  }
  return undefined;
}

@Catch()
export class GlobalExceptionFilter implements ExceptionFilter {
  catch(exception: unknown, host: ArgumentsHost): void {
    const response = host.switchToHttp().getResponse<Response>();
    const isHttp = exception instanceof HttpException;
    const isOversizedBody = typeof exception === 'object' && exception !== null && 'type' in exception && exception.type === 'entity.too.large' && 'status' in exception && exception.status === 413;
    const isUnsupportedEncoding = typeof exception === 'object' && exception !== null && 'type' in exception && exception.type === 'encoding.unsupported' && 'status' in exception && exception.status === 415;
    const status = isHttp
      ? exception.getStatus()
      : isOversizedBody ? HttpStatus.PAYLOAD_TOO_LARGE : isUnsupportedEncoding ? HttpStatus.UNSUPPORTED_MEDIA_TYPE : HttpStatus.INTERNAL_SERVER_ERROR;
    const code = isHttp && status < 500 ? safeErrorCode(exception) : undefined;
    const exposesValidationFields = status === HttpStatus.BAD_REQUEST
      || (status === HttpStatus.CONFLICT && code === 'FILE_REQUIRED_EVIDENCE');
    const payload = isHttp && code === 'MATERIAL_ANALYSIS_ALREADY_ACTIVE' ? exception.getResponse() : undefined;
    const requestNumber = typeof payload === 'object' && payload !== null && 'requestNumber' in payload && typeof payload.requestNumber === 'string'
      && /^(?:ZX-MFA-[0-9]{8,12}|MFA-[A-Z0-9-]{1,64})$/.test(payload.requestNumber) ? payload.requestNumber : undefined;
    const message = status >= 500 ? '服务暂时不可用'
      : requestNumber ? `该失效物料已有在办解析单（${requestNumber}）`
      : code ? PLATFORM_ERROR_MESSAGES[code] : '请求无法处理';
    const traceId = requestTraceId(host.switchToHttp().getRequest?.());
    response.setHeader('X-Request-Id', traceId);

    response.status(status).json(
      toErrorResponse({
        code: status >= 500 ? 'INTERNAL_ERROR' : (code ?? `HTTP_${status}`),
        message,
        fields: exposesValidationFields && code && exception instanceof ControlledValidationException ? exception.fields : undefined,
        traceId,
        cause: exception,
      }),
    );
  }
}
