import { createParamDecorator, ExecutionContext } from '@nestjs/common';
import type { RequestWithUser } from '../../modules/auth/interfaces/request-with-user.interface';
import { TenantContext } from '../context/tenant.context';

export const TenantId = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): string | undefined => {
    const request = ctx.switchToHttp().getRequest<RequestWithUser>();
    return request?.user?.tenantId ?? TenantContext.getTenantId();
  },
);
