import {
  ConflictException,
  Injectable,
  NotFoundException,
  UnauthorizedException,
} from '@nestjs/common';
import * as bcrypt from 'bcrypt';
import { CreateUserDto } from './dto/create-user.dto';
import { UpdateUserDto } from './dto/update-user.dto';
import { UserRepository } from './repositories/user.repository';
import { BaseService } from '../../common/abstracts/base.service';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';
import { UpdateProfileDto } from './dto/update-profile.dto';
import { ChangePasswordDto } from './dto/change-password.dto';

@Injectable()
export class UsersService extends BaseService<
  any,
  CreateUserDto,
  UpdateUserDto
> {
  constructor(protected readonly userRepository: UserRepository) {
    super(userRepository);
  }

  async findByTenant() {
    return this.userRepository.findByTenant();
  }

  async getProfile(userId: string) {
    const user = await this.userRepository.findProfileById(userId);
    if (!user) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return {
      id: user.id,
      username: user.username,
      email: user.email,
      farmName: user.tenant?.name ?? '',
    };
  }

  async updateProfile(userId: string, updateProfileDto: UpdateProfileDto) {
    const data: { username?: string; email?: string } = {};
    if (updateProfileDto.username !== undefined) {
      data.username = updateProfileDto.username.trim();
    }
    if (updateProfileDto.email !== undefined) {
      const normalizedEmail = updateProfileDto.email.trim().toLowerCase();
      const existing = await this.userRepository.findByEmail(normalizedEmail);
      if (existing && existing.id !== userId) {
        throw new ConflictException('El email ya esta en uso');
      }
      data.email = normalizedEmail;
    }

    return this.userRepository.updateProfile(userId, data);
  }

  async changePassword(userId: string, changePasswordDto: ChangePasswordDto) {
    const credential = await this.userRepository.findCredentialByUserId(userId);
    if (!credential) {
      throw new NotFoundException('Credenciales no encontradas');
    }

    const isValid = await bcrypt.compare(
      changePasswordDto.currentPassword,
      credential.password,
    );

    if (!isValid) {
      throw new UnauthorizedException('El password es incorrecto');
    }

    const salt = await bcrypt.genSalt();
    const hash = await bcrypt.hash(changePasswordDto.newPassword, salt);
    await this.userRepository.updateCredentialPassword(userId, hash);

    return { message: 'Password actualizado correctamente' };
  }

  async deleteAccount(userId: string) {
    const result = await this.userRepository.deleteUserWithTenant(userId);
    if (!result) {
      throw new NotFoundException('Usuario no encontrado');
    }
    return {
      message: 'Cuenta eliminada correctamente',
      deletedUserId: result.deletedUserId,
    };
  }
}
