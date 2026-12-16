import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  Query,
  Request,
} from '@nestjs/common';
import { Prisma, UserRole } from '@prisma/client';
import { Public } from '../auth/decorator/public.decorator';
import { Roles } from '../auth/decorator/roles.decorator';
import { AuthenticatedRequest } from '../common/authenticated-request';
import { resolveParishForUser } from '../common/user.utils';
import { PrismaService } from '../prisma/prisma.service';
import { ParishService } from './parish.service';
import { SignUpParishDto } from './dto/signupParish.dto';
import { SetSleepingDto } from '../common/dto/set-sleeping.dto';

@Controller('parishes')
export class ParishController {
  constructor(
    private readonly parishService: ParishService,
    private readonly prismaService: PrismaService
  ) {}

  @Get('/me/dashboard')
  @Roles(UserRole.PARISH)
  async myDashboard(@Request() request: AuthenticatedRequest) {
    const parish = await resolveParishForUser(
      this.prismaService,
      request.user.id
    );
    return this.parishService.getDashboard(parish.parishId);
  }

  @Get()
  @Roles(UserRole.ADMIN)
  findAll(@Query('city') city?: string, @Query('name') name?: string) {
    return this.parishService.findAll({ city, name });
  }

  @Public()
  @Get('/visible')
  findAllVisible() {
    return this.parishService.findAllVisible();
  }

  @Public()
  @Get('/masses')
  findAllMasses() {
    return this.parishService.findAllMasses();
  }

  @Get(':id')
  @Roles(UserRole.ADMIN)
  findOne(@Param('id') id: string) {
    return this.parishService.findParish(id);
  }

  @Patch(':id')
  @Roles(UserRole.PARISH, UserRole.ADMIN)
  update(
    @Param('id') id: string,
    @Body() updateParishDto: Prisma.ParishUpdateInput,
    @Request() request: AuthenticatedRequest
  ) {
    return this.parishService.update(id, updateParishDto, request.user);
  }

  // No DELETE: a parish is put to sleep instead (see ParishService.setSleeping).
  @Get(':id/sleep-check')
  @Roles(UserRole.ADMIN)
  sleepCheck(@Param('id') id: string) {
    return this.parishService.getSleepCheck(id);
  }

  @Patch(':id/sleep')
  @Roles(UserRole.ADMIN)
  sleep(@Param('id') id: string, @Body() input: SetSleepingDto) {
    return this.parishService.setSleeping(id, input.sleeping);
  }

  @Post('/new')
  @Roles(UserRole.ADMIN)
  create(@Body() input: SignUpParishDto, @Request() request: AuthenticatedRequest) {
    return this.parishService.createParish(input, request.user);
  }

  @Post(':id/resend-setup')
  @Roles(UserRole.ADMIN)
  resendSetup(@Param('id') id: string) {
    return this.parishService.resendSetupLink(id);
  }

  @Post(':id/send-password-reset')
  @Roles(UserRole.ADMIN)
  sendPasswordReset(@Param('id') id: string) {
    return this.parishService.sendPasswordReset(id);
  }

  @Patch(':id/block')
  @Roles(UserRole.ADMIN)
  block(@Param('id') id: string, @Body('isBlocked') isBlocked: boolean) {
    return this.parishService.setBlocked(id, isBlocked);
  }

  @Patch(':id/payout-block')
  @Roles(UserRole.ADMIN)
  payoutBlock(
    @Param('id') id: string,
    @Body('payoutBlocked') payoutBlocked: boolean
  ) {
    return this.parishService.setPayoutBlocked(id, payoutBlocked);
  }

  @Patch(':id/payout-method')
  @Roles(UserRole.ADMIN, UserRole.PARISH)
  payoutMethod(
    @Param('id') id: string,
    @Body('payoutNumber') payoutNumber: string,
    @Request() request: AuthenticatedRequest
  ) {
    return this.parishService.setPayoutNumber(id, payoutNumber, request.user);
  }
}
