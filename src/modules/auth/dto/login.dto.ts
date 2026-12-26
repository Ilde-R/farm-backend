import { ApiProperty, ApiPropertyOptional } from '@nestjs/swagger';
import { IsEmail, IsOptional, IsString } from 'class-validator';

export class LoginDto {
  @ApiPropertyOptional({
    example: 'juanperez',
    description: 'Opcional (el login autentica por email y password)',
  })
  @IsOptional()
  @IsString()
  username?: string;

  @ApiProperty({ example: 'juan@granja.com' })
  @IsEmail()
  email!: string;

  @ApiProperty({ example: 'Password123!', minLength: 8 })
  @IsString()
  password!: string;
}
