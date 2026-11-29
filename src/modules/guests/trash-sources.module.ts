import { Global, Module } from '@nestjs/common';
import { TrashSources } from './application/trash/trash-sources';

/** O registro das fontes da Lixeira, um por processo. */
@Global()
@Module({ providers: [TrashSources], exports: [TrashSources] })
export class TrashSourcesModule {}
