import {
  CallHandler,
  ExecutionContext,
  Injectable,
  NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import type { RequestWithUser } from '../../modules/auth/interfaces/request-with-user.interface';
import { TenantContext } from '../context/tenant.context';

@Injectable()
export class TenantContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }

    const request = context.switchToHttp().getRequest<RequestWithUser>();
    const tenantId = request?.user?.tenantId;
    const userId = request?.user?.sub;

    if (!tenantId) {
      return next.handle();
    }

    return new Observable((subscriber) => {
      return TenantContext.run({ tenantId, userId }, () => {
        const subscription = next.handle().subscribe(subscriber);
        return () => subscription.unsubscribe();
      });
    });
  }
}
