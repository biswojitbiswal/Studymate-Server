import { Module } from '@nestjs/common';
import { PrismaModule } from './prisma/prisma.module';
import { ConfigModule } from '@nestjs/config';
import { LoggerModule } from './common/logger/logger.module';
import { AllExceptionFilter } from './common/filters/all-exception.filter';
import { MongoExceptionFilter } from './common/filters/mongo-exception.filter';
import { PrismaExceptionFilter } from './common/filters/prisma-exception.filter';
import { APP_FILTER, APP_GUARD } from '@nestjs/core';
import { AuthGuard } from './common/guards/auth.guard';
import { AccountAccessGuard } from './common/guards/account-access.guard';
import { RolesGuard } from './common/guards/roles.guard';
import { AuthModule } from './auth/auth.module';
import { CloudinaryModule } from './cloudinary/cloudinary.module';
import { BoardModule } from './board/board.module';
import { LevelModule } from './level/level.module';
import { SubjectModule } from './subject/subject.module';
import { LanguageModule } from './language/language.module';
import { TaskModule } from './task/task.module';
import { TuitionClassModule } from './tuition-class/tuition-class.module';
import { SessionModule } from './session/session.module';
import { TutorScheduleModule } from './tutor-schedule/tutor-schedule.module';
import { AttendanceModule } from './attendance/attendance.module';
import { MeetingModule } from './meeting/meeting.module';
import { ScheduleModule } from '@nestjs/schedule';
import { CronModule } from './cron-job/cron-job.module';
import { StudentModule } from './student/student.module';
import { TutorModule } from './tutor/tutor.module';
import { CommissionModule } from './commision/commission.module';
import { TaxSettingModule } from './tax/tax-setting.module';
import { CouponModule } from './coupon/coupon.module';
import { OrderModule } from './order/order.module';
import { PaymentModule } from './payment/payment.module';
import { ClassEnrollmentModule } from './class-enrollment/class-enrollment.module';
import { ResourceModule } from 'resources/resources.module';
import { AssignmentModule } from 'assignments/assignment.module';
import { WishlistModule } from 'wishlist/wishlist.module';
import { ReviewModule } from 'review/review.module';
import { NotificationModule } from 'notification/notification.module';
import { WebsocketModule } from 'websocket/websocket.module';
import { QueueModule } from 'queue/queue.module';
import { ChatModule } from 'chat/chat.module';
import { PayoutModule } from 'payout/payout.module';
import { AdminModule } from 'admin/admin.module';
import { InvoiceModule } from './invoice/invoice.module';
import { HealthModule } from 'health/health.module';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import { ThrottlerStorageRedisService } from '@nest-lab/throttler-storage-redis';
import { connection } from 'config/redis.config';
import { UserThrottlerGuard } from 'common/guards/user-throttler.guard';
import { AiModule } from 'ai/ai.module';
import { StudyAssistantModule } from 'study-assistant/study-assistant.module';


@Module({
  imports: [
    ConfigModule.forRoot({
      isGlobal: true, // makes .env available everywhere
    }),
    ScheduleModule.forRoot(),
    ThrottlerModule.forRoot({
      throttlers: [
        {
          name: 'ip',
          ttl: 60_000, // 1 minute
          limit: 10, // 20 requests per minute
        },
        {
          name: 'user',
          ttl: 60_000,
          limit: 10,
        },
      ],
      storage: new ThrottlerStorageRedisService(connection)
    }),
    CronModule,
    LoggerModule,
    PrismaModule,
    HealthModule,
    AuthModule,
    CloudinaryModule,
    BoardModule,
    LevelModule,
    SubjectModule,
    LanguageModule,
    TaskModule,
    TuitionClassModule,
    SessionModule,
    TutorScheduleModule,
    AttendanceModule,
    MeetingModule,
    StudentModule,
    TutorModule,
    CommissionModule,
    TaxSettingModule,
    CouponModule,
    OrderModule,
    PaymentModule,
    ClassEnrollmentModule,
    AssignmentModule,
    ResourceModule,
    WishlistModule,
    ReviewModule,
    NotificationModule,
    WebsocketModule,
    QueueModule,
    ChatModule,
    PayoutModule,
    AdminModule,
    InvoiceModule,
    AiModule,
    StudyAssistantModule
  ],
  providers: [
    {
      provide: APP_FILTER,
      useClass: AllExceptionFilter,
    },
    {
      provide: APP_GUARD,
      useClass: AuthGuard
    },
    {
      provide: APP_GUARD,
      useClass: AccountAccessGuard
    },
    {
      provide: APP_GUARD,
      useClass: RolesGuard
    },
    {
      provide: APP_GUARD,
      useClass: ThrottlerGuard
    },
    {
      provide: APP_GUARD,
      useClass: UserThrottlerGuard,
    },
  ]
})
export class AppModule { }
