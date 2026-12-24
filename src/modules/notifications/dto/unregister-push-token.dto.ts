import { ApiProperty } from '@nestjs/swagger';
import { IsNotEmpty, IsString } from 'class-validator';

export class UnregisterPushTokenDto {
  @ApiProperty({
    example: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]',
    description: 'Expo Push Token a eliminar (por ejemplo al cerrar sesión)',
  })
  @IsNotEmpty()
  @IsString()
  token!: string;
}
