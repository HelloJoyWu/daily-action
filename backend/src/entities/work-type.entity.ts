import {
  Column,
  CreateDateColumn,
  Entity,
  OneToMany,
  PrimaryColumn,
  UpdateDateColumn,
} from 'typeorm';
import { Work } from './work.entity';

/**
 * REQ-001 工作種類。
 * 名稱去除前後空白後保存，不分英文大小寫判斷重複（A1）；由 name_key 唯一鍵保證。
 */
@Entity({ name: 'work_type' })
export class WorkType {
  @PrimaryColumn({ type: 'char', length: 36 })
  id!: string;

  @Column({ type: 'varchar', length: 50 })
  name!: string;

  /** 生成欄位 LOWER(name)（唯讀），僅用於唯一索引 */
  @Column({
    name: 'name_key',
    type: 'varchar',
    length: 100,
    insert: false,
    update: false,
    select: false,
  })
  nameKey?: string;

  /** #RRGGBB，統一存大寫 */
  @Column({ type: 'char', length: 7 })
  color!: string;

  @CreateDateColumn({ name: 'created_at', type: 'datetime', precision: 3 })
  createdAt!: Date;

  @UpdateDateColumn({ name: 'updated_at', type: 'datetime', precision: 3 })
  updatedAt!: Date;

  @OneToMany(() => Work, (work) => work.workType)
  works?: Work[];
}
