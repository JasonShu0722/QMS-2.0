import { Injectable } from '@nestjs/common';
import { INTERNAL_EIGHT_D_DOMAINS } from '../../common/eight-d/internal-eight-d-domain.js';
import { InternalEightDHttpService, toCoreEightDIssue } from '../../common/eight-d/internal-eight-d-http.js';
import { ProcessEightDService } from '../process-quality/process-eight-d.service.js';
import type { ProcessEightDActor } from '../process-quality/process-eight-d.types.js';
import type { IssueCustomerEightDDto } from './customer-eight-d.dto.js';

@Injectable()
export class CustomerEightDService extends InternalEightDHttpService {
  constructor(core: ProcessEightDService) {
    if (core.domain !== INTERNAL_EIGHT_D_DOMAINS.CUSTOMER) throw new Error('INTERNAL_EIGHT_D_DOMAIN_INVALID');
    super(core);
  }

  override issue(actor: ProcessEightDActor, input: IssueCustomerEightDDto, traceId: string, key: string) {
    return this.core.issue(actor, toCoreEightDIssue(input), traceId, key);
  }
}
