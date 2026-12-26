import { ApiProperty } from '@nestjs/swagger';
import {
  IsEmail,
  IsString,
  IsStrongPassword,
  Matches,
  MinLength,
} from 'class-validator';

export class ResetPasswordDto {
  @ApiProperty({ example: 'usuario@ejemplo.com' })
  @IsEmail({}, { message: 'Debe proporcionar un correo electrónico válido' })
  email!: string;

  @ApiProperty({
    example: '482910',
    description: 'Código OTP de 6 dígitos enviado por correo',
  })
  @IsString()
  @Matches(/^\d{6}$/, { message: 'El código debe ser de 6 dígitos numéricos' })
  code!: string;

  @ApiProperty({ example: 'NuevaClave123!', minLength: 8 })
  @IsString()
  @IsStrongPassword()
  @MinLength(8, {
    message: 'La nueva contraseña debe tener al menos 8 caracteres',
  })
  newPassword!: string;
}
