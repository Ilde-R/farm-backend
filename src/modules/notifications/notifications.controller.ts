import { Body, Controller, Delete, HttpCode, HttpStatus, Post, Req } from '@nestjs/common';
import { ApiBearerAuth, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { RequestWithUser } from '../auth/interfaces/request-with-user.interface';
import { ExpoService } from './expo.service';
import { RegisterPushTokenDto } from './dto/register-push-token.dto';
import { UnregisterPushTokenDto } from './dto/unregister-push-token.dto';

@ApiTags('Notificaciones')
@ApiBearerAuth()
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly expoService: ExpoService) {}

  @Post('push-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Registrar o actualizar Expo Push Token del usuario' })
  registerPushToken(
    @Req() req: RequestWithUser,
    @Body() dto: RegisterPushTokenDto,
  ) {
    return this.expoService.registerToken(req.user.sub, dto.token, dto.platform);
  }

  @Delete('push-token')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Eliminar Expo Push Token del usuario (logout)' })
  unregisterPushToken(
    @Req() req: RequestWithUser,
    @Body() dto: UnregisterPushTokenDto,
  ) {
    return this.expoService.unregisterToken(req.user.sub, dto.token);
  }
}
