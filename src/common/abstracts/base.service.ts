import { NotFoundException } from '@nestjs/common';
import { BaseRepository } from './base.repository';
import { PaginationQueryDto } from '../dto/pagination-query.dto';

export abstract class BaseService<T, CreateDto, UpdateDto> {
  constructor(
    protected readonly repository: BaseRepository<T, CreateDto, UpdateDto>,
  ) {}

  async create(createDto: CreateDto): Promise<T> {
    return this.repository.create(createDto);
  }

  async findAll(pagination: PaginationQueryDto) {
    return this.repository.findAll(pagination);
  }

  async findOne(id: string): Promise<T> {
    const record = await this.repository.findOne(id);

    if (!record) {
      throw new NotFoundException('Registro no encontrado o no autorizado');
    }

    return record;
  }

  async update(id: string, updateDto: UpdateDto): Promise<T> {
    try {
      return await this.repository.update(id, updateDto);
    } catch (error: any) {
      if (error?.code === 'P2025') {
        throw new NotFoundException();
      }
      throw error;
    }
  }

  async remove(id: string): Promise<void> {
    try {
      await this.findOne(id);
      await this.repository.remove(id);
    } catch (error: any) {
      if (error?.code === 'P2025') {
        throw new NotFoundException('Registro no encontrado o no autorizado');
      }
      throw error;
    }
  }
}
