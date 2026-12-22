import type { Industry } from './industries.ts';

/** Every label a document can carry, in any industry. Each industry uses the ones it lists in industries.ts. */
export const documentTypes: Record<string, string> = {
  // Insurance
  claim_form: 'Claim form',
  police_report: 'Police report',
  drivers_licence: "Driver's licence",
  vehicle_registration: 'Vehicle registration',
  repair_quote: 'Repair quote',
  assessor_report: "Assessor's report",
  invoice: 'Invoice',
  receipt: 'Receipt',
  id_document: 'ID document',
  policy_schedule: 'Policy schedule',
  proof_of_ownership: 'Proof of ownership',
  damage_photo: 'Photo of damage',
  death_certificate: 'Death certificate',
  burial_permit: 'Burial permit',
  affidavit: 'Affidavit',
  medical_report: 'Medical report',
  // Money and identity
  loan_application: 'Loan application form',
  proof_of_address: 'Proof of address',
  payslip: 'Payslip',
  bank_statement: 'Bank statement',
  employment_letter: "Employer's letter",
  credit_report: 'Credit report',
  financial_statements: 'Financial statements',
  tax_clearance: 'Tax clearance certificate',
  company_registration: 'Company registration',
  business_plan: 'Business plan',
  guarantee: 'Guarantee',
  proof_of_payment: 'Proof of payment',
  // Property
  title_deed: 'Title deed',
  valuation_report: 'Valuation report',
  tenant_application: 'Tenant application form',
  lease_agreement: 'Lease agreement',
  sale_agreement: 'Sale agreement',
  inspection_report: 'Inspection report',
  reference_letter: 'Reference letter',
  // Legal
  engagement_letter: 'Engagement letter',
  power_of_attorney: 'Power of attorney',
  court_papers: 'Court papers',
  court_order: 'Court order or judgment',
  witness_statement: 'Witness statement',
  contract: 'Contract',
  correspondence: 'Letter or email',
  will: 'Will',
  marriage_certificate: 'Marriage certificate',
  birth_certificate: 'Birth certificate',
  // Freight and customs
  commercial_invoice: 'Commercial invoice',
  packing_list: 'Packing list',
  transport_document: 'Bill of lading or waybill',
  certificate_of_origin: 'Certificate of origin',
  import_permit: 'Import or export permit',
  customs_declaration: 'Customs declaration',
  health_certificate: 'Health or plant certificate',
  insurance_certificate: 'Insurance certificate',
  conformity_certificate: 'Certificate of conformity',
  // Staff
  employment_contract: 'Employment contract',
  work_permit: 'Work permit',
  qualification: 'Qualification certificate',
  cv: 'CV',
  bank_details: 'Bank details',
  tax_details: 'Tax details',
  police_clearance: 'Police clearance',
  professional_licence: 'Professional licence',
  other: 'Other',
};

/** The labels one industry uses, always ending with "Other". */
export const documentTypesFor = (industry: Industry): Record<string, string> =>
  Object.fromEntries([...industry.documents, 'other'].map((id) => [id, documentTypes[id]]));
