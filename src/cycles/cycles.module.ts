import {
  Body,
  Controller,
  Delete,
  Get,
  Module,
  Param,
  ParseIntPipe,
  Post,
} from '@nestjs/common';
import { AdminLevels, Roles } from '../auth/roles.guard';
import { CyclesService } from './cycles.service';
import { AcademicCycleStatus } from '@prisma/client';

@Controller('admin/cycles')
@Roles('ADMIN')
export class CyclesController {
  constructor(private readonly cycles: CyclesService) {}
  @Get() list() {
    return this.cycles.list();
  }
  @Post() create(@Body() body: unknown) {
    return this.cycles.create(body);
  }
  @Get(':id') detail(@Param('id', ParseIntPipe) id: number) {
    return this.cycles.detail(id);
  }
  @Get(':id/groups') groups(@Param('id', ParseIntPipe) id: number) {
    return this.cycles.groups(id);
  }
  @Get(':id/branches/:branchId/groups') branchGroups(
    @Param('id', ParseIntPipe) id: number,
    @Param('branchId', ParseIntPipe) branchId: number,
  ) {
    return this.cycles.groups(id, branchId);
  }
  @Get(':id/branches/:branchId/available-groups') availableGroups(
    @Param('id', ParseIntPipe) id: number,
    @Param('branchId', ParseIntPipe) branchId: number,
  ) {
    return this.cycles.availableGroups(id, branchId);
  }
  @Post(':id/groups') addGroup(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
  ) {
    return this.cycles.addCycleGroup(id, body);
  }
  @Post(':id/branches') addBranch(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
  ) {
    return this.cycles.addCycleBranch(id, body);
  }
  @Post(':id/branches/configure') configureBranch(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
  ) {
    return this.cycles.configureCycleBranch(id, body);
  }
  @Delete(':id/branches/:branchId')
  @AdminLevels('MAIN')
  deleteBranch(
    @Param('id', ParseIntPipe) id: number,
    @Param('branchId', ParseIntPipe) branchId: number,
  ) {
    return this.cycles.deleteCycleBranch(id, branchId);
  }
  @Delete(':id/groups/:groupId')
  @AdminLevels('MAIN')
  deleteGroup(
    @Param('id', ParseIntPipe) id: number,
    @Param('groupId', ParseIntPipe) groupId: number,
  ) {
    return this.cycles.deleteCycleGroup(id, groupId);
  }
  @Delete(':id')
  @AdminLevels('MAIN')
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.cycles.deleteCycle(id);
  }
  @Post(':id/activate') activate(@Param('id', ParseIntPipe) id: number) {
    return this.cycles.transition(id, AcademicCycleStatus.ACTIVE);
  }
  @Post(':id/close') close(@Param('id', ParseIntPipe) id: number) {
    return this.cycles.transition(id, AcademicCycleStatus.CLOSED);
  }
  @Post(':id') edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
  ) {
    return this.cycles.create(body, id);
  }
  @Post(':id/details') editDetails(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
  ) {
    return this.cycles.updateDetails(id, body);
  }
  @Get(':id/available-students') available(
    @Param('id', ParseIntPipe) id: number,
  ) {
    return this.cycles.available(id);
  }
  @Get(':id/enrollments') enrollments(@Param('id', ParseIntPipe) id: number) {
    return this.cycles.enrollments(id);
  }
  @Post('enrollments/:enrollmentId/transfer') transfer(
    @Param('enrollmentId', ParseIntPipe) enrollmentId: number,
    @Body() body: unknown,
  ) {
    return this.cycles.transfer(enrollmentId, body);
  }
}
@Controller('admin/branches')
@Roles('ADMIN')
export class BranchesController {
  constructor(private readonly cycles: CyclesService) {}
  @Get() list() {
    return this.cycles.branches();
  }
  @Post() create(@Body() body: unknown) {
    return this.cycles.saveBranch(body);
  }
  @Post(':id') edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
  ) {
    return this.cycles.saveBranch(body, id);
  }
  @Delete(':id')
  @AdminLevels('MAIN')
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.cycles.deleteBranch(id);
  }
}
@Controller('admin/groups')
@Roles('ADMIN')
export class GroupsController {
  constructor(private readonly cycles: CyclesService) {}
  @Get() list() {
    return this.cycles.reusableGroups();
  }
  @Post() create(@Body() body: unknown) {
    return this.cycles.saveGroup(body);
  }
  @Delete(':id')
  @AdminLevels('MAIN')
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.cycles.deleteGroup(id);
  }
  @Post(':id') edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
  ) {
    return this.cycles.saveGroup(body, id);
  }
}
@Controller('admin/fees')
@Roles('ADMIN')
export class FeesController {
  constructor(private readonly cycles: CyclesService) {}
  @Get() list() {
    return this.cycles.reusableFees();
  }
  @Post() create(@Body() body: unknown) {
    return this.cycles.saveFee(body);
  }
  @Delete(':id')
  @AdminLevels('MAIN')
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.cycles.deleteFee(id);
  }
  @Post(':id') edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
  ) {
    return this.cycles.saveFee(body, id);
  }
}
@Controller('admin/pensions')
@Roles('ADMIN')
export class PensionsController {
  constructor(private readonly cycles: CyclesService) {}
  @Get() list() {
    return this.cycles.reusablePensions();
  }
  @Post() create(@Body() body: unknown) {
    return this.cycles.savePension(body);
  }
  @Delete(':id')
  @AdminLevels('MAIN')
  delete(@Param('id', ParseIntPipe) id: number) {
    return this.cycles.deletePension(id);
  }
  @Post(':id') edit(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: unknown,
  ) {
    return this.cycles.savePension(body, id);
  }
}
@Module({
  controllers: [
    CyclesController,
    GroupsController,
    FeesController,
    PensionsController,
    BranchesController,
  ],
  providers: [CyclesService],
  exports: [CyclesService],
})
export class CyclesModule {}
