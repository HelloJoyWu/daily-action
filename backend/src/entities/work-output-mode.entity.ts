import { Entity, JoinColumn, ManyToOne, PrimaryColumn } from 'typeorm';
import { Work } from './work.entity';

/**
 * 工作的輸出性質（多選）。
 * 【待 SA 確認】選項是否只有 ADD／UPDATE、是否至少需選一項。
 * 目前以固定 enum 實作；若改成使用者可管理的選項清單，需另開資料表。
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
