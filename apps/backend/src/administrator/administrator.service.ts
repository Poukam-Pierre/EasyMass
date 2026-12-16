import {
  ConflictException,
  ForbiddenException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import { PrismaService } from '../prisma/prisma.service';
import { Prisma, UserRole } from '@prisma/client';
import { findUserByEmail, flattenUserRole } from '../common/user.utils';

@Injectable()
export class AdministratorService {
  constructor(private readonly prismaService: PrismaService) {}

  async create(
    createAdminDto: Omit<Prisma.AdministratorCreateInput, 'user'>,
    email: string,
    password: string
  ) {
    return this.prismaService.administrator.create({
      data: {
        ...createAdminDto,
        user: {
          create: {
            email,
            password,
            role: UserRole.ADMIN,
            // Admin accounts are still created with a password chosen by
            // the creating admin, not through the account-setup link, so
            // there's nothing for them to verify before logging in.
            emailVerifiedAt: new Date(),
          },
        },
      },
      include: { user: true },
    });
  }

  async findAll() {
    return this.prismaService.administrator.findMany();
  }

  async findOne(adminId: string) {
    return this.prismaService.administrator.findUnique({
      where: {
        adminId,
      },
    });
  }

  async findOneByMail(email: string) {
    const user = await findUserByEmail(this.prismaService, email);
    const flattened = user && flattenUserRole(user);
    return flattened?.role === UserRole.ADMIN ? flattened : null;
  }

  async update(
    adminId: string,
    updateAdminDto: Prisma.AdministratorUpdateInput
  ) {
    return this.prismaService.administrator.update({
      where: {
        adminId,
      },
      data: updateAdminDto,
    });
  }

  /**
   * Sleep mode replaces deletion: parishes keep pointing at the admin who
   * created them, so the record must stay. A sleeping admin can't log in
   * (see AuthService.login) and their open session is ended here; a still
   * valid access token runs out within its 15-minute lifetime.
   */
  async setSleeping(adminId: string, sleeping: boolean, requestUserId: string) {
    const admin = await this.prismaService.administrator.findUnique({
      where: { adminId },
    });
    if (!admin) throw new NotFoundException('Administrator not found.');

    if (!sleeping) {
      return this.prismaService.administrator.update({
        where: { adminId },
        data: { sleepingAt: null },
      });
    }

    if (admin.userId === requestUserId) {
      throw new ForbiddenException('cannotSleepSelf', {
        cause: new Error(),
        description: 'You cannot put your own account to sleep.',
      });
    }

    return this.prismaService.$transaction(async (tx) => {
      const awakeOthers = await tx.administrator.count({
        where: { sleepingAt: null, adminId: { not: adminId } },
      });
      if (awakeOthers === 0) {
        throw new ConflictException('lastAwakeAdmin', {
          cause: new Error(),
          description: 'At least one administrator must stay awake.',
        });
      }
      await tx.refreshToken.deleteMany({ where: { userId: admin.userId } });
      return tx.administrator.update({
        where: { adminId },
        data: { sleepingAt: new Date() },
      });
    });
  }
}
