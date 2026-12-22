import {z} from 'zod';
import {roles, employeeTeams, stages, sources, taskStatuses, visitKinds, proposalStatuses, draftFields, importedProjectStages} from './model';
import {netMeteringStatuses,requirementStatuses} from './net-metering';

const uuid = z.uuid();
const text = (max: number) => z.string().trim().max(max);
const required = (max:number) => text(max).min(1);
const day = z.iso.date().nullable();
const at = z.iso.datetime({offset:true});
const unsafeWindows = /[<>:"/\\|?*\u0000-\u001f]|[. ]$|^(?:con|prn|aux|nul|com[1-9¹²³]|lpt[1-9¹²³])(?:\.|$)/i;
const folder = text(100).refine(value => !value || !unsafeWindows.test(value), 'Enter a safe single folder name');
export const draftSchema = z.object({
  name:text(200),contact:text(200),address:text(500),interest:text(500),notes:text(4000),
  proposed_visit:text(200),uncertain:z.array(z.enum(Object.keys(draftFields) as [keyof typeof draftFields,...(keyof typeof draftFields)[]])).max(6)
});
const assessment = z.object({summary:required(4000), recommended_kw:z.number().positive().max(100000).optional(), observed_at:at.optional()});
export const writeSchema = z.discriminatedUnion('op',[
  z.object({op:z.literal('inquiry'),id:uuid.optional(),source:z.enum(sources),raw_text:text(12000),draft:draftSchema,
    isb:text(64),matched_client:uuid.nullable(),approved:z.literal(true),create_client:z.boolean()}),
  z.object({op:z.literal('client'),id:uuid,name:required(200),contact:text(200),address:text(500),interest:text(500),
    stage:z.enum(stages).optional(),owner:uuid.nullable(),next_action:text(500),archive_folder:folder}),
  z.object({op:z.literal('task'),client_id:uuid,title:required(300),assignee:uuid,due_date:day}),
  z.object({op:z.literal('task_status'),id:uuid,status:z.enum(taskStatuses),pending_reason:text(500).nullable(),next_check:day}),
  z.object({op:z.literal('visit'),client_id:uuid,id:uuid.optional(),kind:z.enum(visitKinds),engineer:uuid,
    calendar_ids:z.array(z.number().int().positive().max(2147483647)).min(1).max(10),starts_at:at,ends_at:at,
    address:required(255),notes:text(4000),confirmed:z.boolean(),expected_version:z.string().max(128).nullable().optional(),expected_revision:uuid.optional()}),
  z.object({op:z.literal('cancel_visit'),client_id:uuid,id:uuid,confirmed:z.literal(true),expected_version:z.string().max(128).nullable().optional(),expected_revision:uuid.optional()}),
  z.object({op:z.literal('file_prepare'),client_id:uuid,name:required(200).refine(name=>!/[\u0000-\u001f]/.test(name)),size_bytes:z.number().int().positive().max(26214400)}),
  z.object({op:z.literal('inquiry_file_prepare'),inquiry_id:uuid,name:required(200).refine(name=>!/[\u0000-\u001f]/.test(name)),size_bytes:z.number().int().positive().max(26214400)}),
  z.object({op:z.literal('calendar_event_file_prepare'),event_id:uuid,name:required(200).refine(name=>!/[\u0000-\u001f]/.test(name)),size_bytes:z.number().int().positive().max(26214400)}),
  z.object({op:z.literal('client_stage'),id:uuid,stage:z.enum(stages),note:text(500).optional()}),
  z.object({op:z.literal('proposal'),client_id:uuid,id:uuid.optional(),title:required(300),amount:z.number().min(0).max(999999999999).nullable(),status:z.enum(proposalStatuses),notes:text(4000)}),
  z.object({op:z.literal('assessment'),id:uuid,assessment}),
  z.object({op:z.literal('employee'),id:uuid,active:z.boolean()}),
  z.object({op:z.literal('employee_team'),id:uuid,team:z.enum(employeeTeams)}),
  z.object({op:z.literal('field_engineer'),id:uuid,enabled:z.boolean()}),
  z.object({op:z.literal('retry'),id:uuid}),
  z.object({op:z.literal('retry_visit'),id:uuid}),
  z.object({op:z.literal('reconcile'),id:uuid})
]);
export const emailSchema = z.email().max(254).transform(value=>value.toLowerCase());
export const approvalSchema = z.object({email:emailSchema,name:required(200),role:z.enum(roles),team:z.enum(employeeTeams).optional(),
  password:z.string().min(12).refine(value=>Buffer.byteLength(value,'utf8')<=72).optional()});
export const passwordSignInSchema = z.object({email:emailSchema,password:z.string().min(1).max(1024)});
export const extractionSchema = z.object({text:required(12000)});

const netMeteringClient = {client_id:uuid};
const netMeteringPhase = z.number().int().min(1).max(4);
export const netMeteringSchema = z.discriminatedUnion('op',[
  z.object({...netMeteringClient,op:z.literal('move'),status:z.enum(netMeteringStatuses),pending_reason:text(500)}),
  z.object({...netMeteringClient,op:z.literal('requirement'),phase:netMeteringPhase,id:uuid.optional(),
    label:required(160),status:z.enum(requirementStatuses),file_id:uuid.nullable()}),
  z.object({...netMeteringClient,op:z.literal('remind'),phase:netMeteringPhase,assignee:uuid,due_date:z.iso.date()}),
  z.object({...netMeteringClient,op:z.literal('utility_activated')}),
  z.object({...netMeteringClient,op:z.literal('final_turnover'),notified:z.literal(true),
    documents_handed_over:z.literal(true),credits_explained:z.literal(true)})
]);
export type NetMeteringAction = z.infer<typeof netMeteringSchema>;
export const projectWorkflowSchema = z.discriminatedUnion('op',[
  z.object({...netMeteringClient,op:z.literal('choice'),requested:z.boolean()}),
  z.object({...netMeteringClient,op:z.literal('advance'),expected_stage:z.enum(stages),note:text(500).optional()}),
  z.object({...netMeteringClient,op:z.literal('close_lost'),expected_stage:z.enum(stages),note:text(500).optional()}),
  z.object({...netMeteringClient,op:z.literal('back'),expected_stage:z.enum(stages),target_stage:z.enum(stages),note:text(500).optional()}),
  z.object({...netMeteringClient,op:z.literal('assign_assessment'),engineer:uuid,expected_revision:uuid.optional(),
    starts_at:at,ends_at:at,address:required(255)})
]);
export type ProjectWorkflowAction = z.infer<typeof projectWorkflowSchema>;
export const startImportedProjectSchema = z.object({
  target_isb:required(64),client_name:required(200),target_stage:z.enum(importedProjectStages),requested:z.boolean().nullable()
});
