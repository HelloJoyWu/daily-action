import { Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Work } from './work.entity';

/**
 * 工作的輸出性質：ADD／UPDATE 可複選，至少一項（A3）。
 * 「至少一項」由服務層驗證，並與 Work 在同一交易寫入。
 */
export enum OutputMode {
  ADD = 'ADD',
  UPDATE = 'UPDATE',
}

@Entity({ name: 'work_output_mode' })
export class WorkOutputMode {
  @PrimaryColumn({ name: 'work_id', type: 'char', length: 36 })
  workId!: string;

  @PrimaryColumn({ type: 'enum', enum: OutputMode })
  mode!: OutputMode;

  @ManyToOne(() => Work, (w) => w.outputModes, { onDelete: 'CASCADE' })
  @JoinColumn({ name: 'work_id' })
  work?: Work;
}
