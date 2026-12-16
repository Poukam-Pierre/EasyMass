import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { ScheduleModule } from '@nestjs/schedule';
import { ThrottlerModule } from '@nestjs/throttler';
import { AppController } from './app.controller';
import { AppService } from './app.service';
import { AuthModule } from './auth/auth.module';
import { AuthGuard } from './auth/guard/auth.guards';
import { RolesGuard } from './auth/guard/roles.guard';
import { PaymentModule } from './payment/payment.module';
import { PrismaModule } from './prisma/prisma.module';
import { MassModule } from './mass/mass.module';
import { TransactionsModule } from './transactions/transactions.module';
import { MassOrderModule } from './mass-order/mass-order.module';
import { CityModule } from './city/city.module';
import { MassPriceModule } from './mass-price/mass-price.module';
import { MassPriceBandModule } from './mass-price-band/mass-price-band.module';
import { PlatformSettingsModule } from './platform-settings/platform-settings.module';
import { PricingModule } from './pricing/pricing.module';
import { AdminDashboardModule } from './admin-dashboard/admin-dashboard.module';
import { MassSchedulerModule } from './mass-scheduler/mass-scheduler.module';
import { PaymentSchedulerModule } from './payment-scheduler/payment-scheduler.module';
import { PriestModule } from './priest/priest.module';
import { AccountSetupModule } from './account-setup/account-setup.module';


@Module({
  imports: [
    ScheduleModule.forRoot(),
    // Storage for @RateLimited routes only (it's a global module, so one
    // registration serves every module) — no global ThrottlerGuard, each
    // route opts in with its own limit.
    // 429 body carries an i18n key, like the app's other API errors.
    ThrottlerModule.forRoot({
      throttlers: [{ name: 'default', ttl: 60_000, limit: 5 }],
      errorMessage: 'tooManyAttempts',
    }),
    PrismaModule,
    AuthModule,
    PaymentModule,
    MassModule,
    TransactionsModule,
    MassOrderModule,
    CityModule,
    MassPriceModule,
    MassPriceBandModule,
    PlatformSettingsModule,
    PricingModule,
    AdminDashboardModule,
    MassSchedulerModule,
    PaymentSchedulerModule,
    PriestModule,
    AccountSetupModule,
  ],
  controllers: [AppController],
  providers: [
    AppService,
    // Global auth: every route requires a valid JWT unless marked @Public().
    // RolesGuard runs after AuthGuard and additionally restricts routes
    // marked @Roles(...) to those UserRole(s).
    { provide: APP_GUARD, useClass: AuthGuard },
    { provide: APP_GUARD, useClass: RolesGuard },
  ],
})
export class AppModule {}
