import {
  Body,
  Controller,
  Get,
  Param,
  Patch,
  Post,
  ParseEnumPipe,
  UseGuards,
  BadRequestException,
  Query,
} from '@nestjs/common';
import { AuthGuard } from 'common/guards/auth.guard';
import { Roles as UserRole } from '@prisma/client';
import { GetCurrentUser } from 'common/decorator/get-current-user.decorator';
import { AIUsageService } from './ai-usage.service';
import { AIExecutionService } from './ai-execution.service';
import { ParseMongoIdPipe } from 'common/pipes/parse-mongo-id.pipe';
import { ReconcileAIUsageDto } from './usage-logs/dtos/reconcile-ai-usage.dto';
import { isValidUsage } from './usage-validation';
import { Roles } from 'common/decorator/roles.decorator';
import { RolesGuard } from 'common/guards/roles.guard';
import {
  CreateAIUsageLimitDto,
  UpdateAIUsageLimitDto,
  UpdateAIUsageLimitStatusDto,
} from './limits/dtos/ai-usage-limit.dto';
import { AIUsageLimitService } from './limits/ai-usage-limit.service';
import { AIActivityService } from './ai-activity.service';
import { AIAdminUsageService } from './ai-admin-usage.service';
import { AdminUsageQueryDto } from './dtos/admin-usage-query.dto';

@Controller({ path: 'ai-usage', version: '1' })
@UseGuards(AuthGuard, RolesGuard)
export class AIUsageController {
  constructor(
    private readonly usageLimitService: AIUsageLimitService,
    private readonly usageService: AIUsageService,
    private readonly executions: AIExecutionService,
    private readonly activity: AIActivityService,
    private readonly adminUsage: AIAdminUsageService,
  ) {}

  @Get('me')
  getMyUsage(@GetCurrentUser() user: { id: string; role: UserRole }) {
    return this.usageService.getUsageSummary(user.id, user.role);
  }

  @Roles('ADMIN')
  @Get('accounting/pending')
  getPendingAccounting() {
    return this.executions.getPendingAccounting();
  }

  @Roles('STUDENT')
  @Get('me/activity')
  getMyActivity(@GetCurrentUser() user: { id: string }) {
    return this.activity.getActivity(user.id);
  }

  @Roles('ADMIN')
  @Get('overview')
  getOverview(@Query() query: AdminUsageQueryDto) {
    return this.adminUsage.getOverview(query);
  }

  @Roles('ADMIN')
  @Post('accounting/:id/reconcile')
  reconcile(
    @Param('id', ParseMongoIdPipe) id: string,
    @Body() dto: ReconcileAIUsageDto,
  ) {
    if (!isValidUsage(dto))
      throw new BadRequestException('Invalid token usage totals.');
    return this.executions.reconcile(id, dto);
  }

  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Post('limits')
  create(@Body() dto: CreateAIUsageLimitDto) {
    return this.usageLimitService.create(dto);
  }

  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('limits')
  findAll() {
    return this.usageLimitService.findAll();
  }

  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Get('limits/:role')
  findByRole(@Param('role', new ParseEnumPipe(UserRole)) role: UserRole) {
    return this.usageLimitService.findByRole(role);
  }

  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Patch('limits/:role')
  update(
    @Param('role', new ParseEnumPipe(UserRole)) role: UserRole,

    @Body() dto: UpdateAIUsageLimitDto,
  ) {
    return this.usageLimitService.update(role, dto);
  }

  @UseGuards(AuthGuard, RolesGuard)
  @Roles('ADMIN')
  @Patch('limits/:role/status')
  toggleStatus(
    @Param('role', new ParseEnumPipe(UserRole)) role: UserRole,
    @Body() dto: UpdateAIUsageLimitStatusDto,
  ) {
    return this.usageLimitService.toggleStatus(role, dto.isEnabled);
  }
}
