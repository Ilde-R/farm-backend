import { ApiProperty } from '@nestjs/swagger';
import { IsEmail, IsString, Matches, MinLength } from 'class-validator';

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

  @ApiProperty({ example: 'NuevaClave123!' })
  @IsString()
  @MinLength(6, {
    message: 'La nueva contraseña debe tener al menos 6 caracteres',
  })
  newPassword!: string;
}
