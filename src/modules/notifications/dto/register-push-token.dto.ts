import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsIn, IsNotEmpty, IsOptional, IsString } from 'class-validator';

export class RegisterPushTokenDto {
  @ApiProperty({
    example: 'ExponentPushToken[xxxxxxxxxxxxxxxxxxxxxx]',
    description: 'Expo Push Token generado por expo-notifications en el celular',
  })
  @IsNotEmpty()
  @IsString()
  token!: string;

  @ApiPropertyOptional({
    example: 'android',
    enum: ['android', 'ios'],
    description: 'Plataforma del dispositivo móvil',
  })
  @IsOptional()
  @IsString()
  @IsIn(['android', 'ios'])
  platform?: 'android' | 'ios';
}
