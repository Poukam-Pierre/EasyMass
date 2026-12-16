import { ConflictException, Injectable } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';

@Injectable()
export class CityService {
  constructor(private readonly prismaService: PrismaService) {}

  async create(createCityDto: Prisma.CityCreateInput) {
    return this.prismaService.city.create({ data: createCityDto });
  }

  async findAll() {
    return this.prismaService.city.findMany();
  }

  async findOne(city_id: string) {
    return this.prismaService.city.findUnique({ where: { city_id } });
  }

  async update(city_id: string, updateCityDto: Prisma.CityUpdateInput) {
    return this.prismaService.city.update({
      where: { city_id },
      data: updateCityDto,
    });
  }

  /** A city some parish is registered in can't be deleted — the parish
   * would lose its location. Only unused cities (e.g. typos) can go. */
  async remove(city_id: string) {
    const parishesInCity = await this.prismaService.parish.count({
      where: { city_id },
    });
    if (parishesInCity > 0) throw cityInUse();

    try {
      return await this.prismaService.city.delete({ where: { city_id } });
    } catch (error) {
      // A parish was added to this city between the count and the delete.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2003'
      ) {
        throw cityInUse();
      }
      throw error;
    }
  }
}

function cityInUse() {
  return new ConflictException('cityInUse', {
    cause: new Error(),
    description: 'This city is used by at least one parish and cannot be deleted.',
  });
}
