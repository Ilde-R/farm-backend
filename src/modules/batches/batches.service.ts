import {
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { CreateBatchDto } from './dto/create-batch.dto';
import { UpdateBatchDto } from './dto/update-batch.dto';
import { BatchRepository } from './repositories/batch.repository';
import { PaginationQueryDto } from '../../common/dto/pagination-query.dto';

@Injectable()
export class BatchesService {
  constructor(private readonly batchRepository: BatchRepository) {}

  async create(createBatchDto: CreateBatchDto) {
    const result = await this.batchRepository.create(createBatchDto);

    if (result.status === 'not-found') {
      throw new NotFoundException('Tanque no encontrado o no autorizado');
    }

    if (result.status === 'active-batch-exists') {
      throw new ConflictException(
        'No se puede crear otro lote mientras el tanque tenga un lote activo.',
      );
    }

    return result.batch;
  }

  findAll(pagination: PaginationQueryDto) {
    return this.batchRepository.findAll(pagination);
  }

  async findOne(id: string) {
    const batch = await this.batchRepository.findOne(id);

    if (!batch) {
      throw new NotFoundException('Lote no encontrado o no autorizado');
    }

    return batch;
  }

  harvest(id: string) {
    return this.batchRepository.harvest(id);
  }

  async update(id: string, updateBatchDto: UpdateBatchDto) {
    const batch = await this.batchRepository.update(id, updateBatchDto);

    if (!batch) {
      throw new NotFoundException('Lote o tanque no encontrado o no autorizado');
    }

    return batch;
  }

  async remove(id: string): Promise<{ message: string }> {
    const removed = await this.batchRepository.remove(id);

    if (!removed) {
      throw new NotFoundException('Lote no encontrado o no autorizado');
    }

    return { message: 'Lote eliminado con éxito' };
  }
}
