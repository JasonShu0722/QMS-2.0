import { Module } from '@nestjs/common';
import { DatabaseModule } from '../../database/database.module.js';
import { ProblemReadModule } from '../problem-index/problem-read.module.js';
import { MaterialDefectsController } from './material-defects.controller.js';
import { MaterialDefectsService } from './material-defects.service.js';

@Module({
  imports: [DatabaseModule, ProblemReadModule],
  controllers: [MaterialDefectsController],
  providers: [MaterialDefectsService],
})
export class MaterialDefectsModule {}
