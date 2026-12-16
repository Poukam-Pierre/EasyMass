import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { UserRole } from '@prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { resolveParishForUser } from '../common/user.utils';
import { CreatePriestDto } from './dto/create-priest.dto';
import { UpdatePriestDto } from './dto/update-priest.dto';

export interface PriestFilters {
  available?: boolean;
}

@Injectable()
export class PriestService {
  constructor(private readonly prismaService: PrismaService) {}

  /** Parish-managed roster entry — no User/login, per MVP scope. */
  async create(createPriestDto: CreatePriestDto, homeParishId: string) {
    return this.prismaService.priest.create({
      data: {
        ...createPriestDto,
        homeParish: { connect: { parishId: homeParishId } },
      },
    });
  }

  async findAllForParish(homeParishId: string, filters?: PriestFilters) {
    return this.prismaService.priest.findMany({
      where: {
        homeParishId,
        available: filters?.available,
        // A sleeping priest is never offered as available.
        sleepingAt: filters?.available ? null : undefined,
      },
    });
  }

  async findAll() {
    return this.prismaService.priest.findMany();
  }

  /** Scoped to the calling parish's own roster unless the caller is an
   * admin — a priest belongs to exactly one parish, and its details
   * (birthDate, phoneNumber, authCardImage) shouldn't be readable by other
   * parishes. */
  async findOne(
    priestId: string,
    requestUser: { id: string; role: UserRole }
  ) {
    const priest = await this.prismaService.priest.findUnique({
      where: { priestId },
    });
    if (!priest) throw new NotFoundException('Priest not found');

    await this.assertOwnsPriest(priest, requestUser);
    return priest;
  }

  async update(
    priestId: string,
    updatePriestDto: UpdatePriestDto,
    requestUser: { id: string; role: UserRole }
  ) {
    const priest = await this.prismaService.priest.findUnique({
      where: { priestId },
    });
    if (!priest) throw new NotFoundException('Priest not found');
    await this.assertOwnsPriest(priest, requestUser);

    if (priest.sleepingAt && updatePriestDto.available === true) {
      throw new ConflictException('priestSleeping', {
        cause: new Error(),
        description: 'Wake this priest up before making them available.',
      });
    }

    return this.prismaService.priest.update({
      where: { priestId },
      data: updatePriestDto,
    });
  }

  /** Masses still to come that this priest is assigned to — shown before
   * putting them to sleep, since sleeping doesn't unassign them. */
  async getSleepCheck(
    priestId: string,
    requestUser: { id: string; role: UserRole }
  ) {
    const priest = await this.findOne(priestId, requestUser);
    const upcomingMasses = await this.prismaService.mass.count({
      where: { priestId: priest.priestId, status: { not: 'COMPLETED' } },
    });
    return { upcomingMasses };
  }

  /**
   * Sleep mode replaces deletion: masses keep pointing at the priest, so
   * the record must stay. Asleep = off the available roster and not
   * assignable to new masses. Waking doesn't make them available again —
   * the parish turns that back on when it's true.
   */
  async setSleeping(
    priestId: string,
    sleeping: boolean,
    requestUser: { id: string; role: UserRole }
  ) {
    await this.findOne(priestId, requestUser);
    return this.prismaService.priest.update({
      where: { priestId },
      data: sleeping
        ? { sleepingAt: new Date(), available: false }
        : { sleepingAt: null },
    });
  }

  private async assertOwnsPriest(
    priest: { homeParishId: string | null },
    requestUser: { id: string; role: UserRole }
  ) {
    if (requestUser.role === UserRole.ADMIN) return;

    // Throws ForbiddenException if the caller isn't a parish at all —
    // same helper and error semantics used everywhere else in the app,
    // instead of a bespoke lookup with its own (looser) failure behavior.
    const parish = await resolveParishForUser(
      this.prismaService,
      requestUser.id
    );
    if (priest.homeParishId !== parish.parishId) {
      throw new ForbiddenException('You may only manage priests on your own roster.', {
        cause: new Error(),
      });
    }
  }
}
