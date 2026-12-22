/**
 * Everything that changes from one industry to the next: the words on screen, the documents, the checklists, the checks
 * and what the AI is told. The rest of the app knows only about files, so a new industry is one more entry here.
 *
 * The database columns keep their first names. `policy_number` holds whatever `fields.reference` says, `vehicle_reg`
 * holds `fields.subject`, `loss_date` holds `fields.event`, and `policy_start` and `policy_end` hold `start` and `end`.
 */
type FieldInfo = {
  label: string;
  /** The key the AI gives this detail when it reads a document. */
  key: string;
  /** Tells the AI what belongs here. */
  hint?: string;
} | null;

type ChecklistItem = { type: string; required: boolean };

export interface Industry {
  id: string;
  name: string;
  /** One line for the Settings page. */
  blurb: string;
  words: {
    file: string;
    File: string;
    aFile: string;
    files: string;
    desk: string;
    team: string;
    officer: string;
    /** What the checklists are chosen by. */
    kind: string;
    source: string;
    value: string;
    publicTitle: string;
    publicHint: string;
  };
  fields: { person: NonNullable<FieldInfo>; reference: FieldInfo; subject: FieldInfo; event: FieldInfo; start: FieldInfo; end: FieldInfo };
  /** Check that the event falls between start and end, as a loss must fall inside the policy dates. */
  cover: boolean;
  /** Details that must be the same wherever they appear in one file. */
  compare: { key: string; label: string }[];
  /** Where the headline amount comes from, best first. */
  valueKeys: string[];
  /** Flag a document whose expiry date has passed. */
  checkExpiry: boolean;
  /** Flag these when they are older than this many days. */
  freshFor: Record<string, number>;
  documents: string[];
  checklists: Record<string, ChecklistItem[]>;
  ai: {
    /** As in "You review ... for ...". */
    file: string;
    reader: string;
    keys: string;
    look: string;
    never: string;
  };
}

const need = (type: string): ChecklistItem => ({ type, required: true });
const maybe = (type: string): ChecklistItem => ({ type, required: false });
const THREE_MONTHS = 92;

export const industries: Record<string, Industry> = {
  insurance: {
    id: 'insurance',
    name: 'Insurance claims',
    blurb: 'Motor, property, medical, life and agriculture claims.',
    words: {
      file: 'claim', File: 'Claim', aFile: 'a claim', files: 'claims', desk: 'Claims desk', team: 'claims team', officer: 'claims officer',
      kind: 'Class of business', source: 'Broker or branch', value: 'Claim value',
      publicTitle: 'Send your claim documents', publicHint: 'claim form, ID, photos, quotes, reports',
    },
    fields: {
      person: { label: 'Claimant', key: 'claimant_name' },
      reference: { label: 'Policy number', key: 'policy_number' },
      subject: { label: 'Vehicle registration', key: 'vehicle_registration' },
      event: { label: 'Date of loss', key: 'loss_date' },
      start: { label: 'Policy starts', key: 'policy_start' },
      end: { label: 'Policy ends', key: 'policy_end' },
    },
    cover: true,
    compare: [{ key: 'vehicle_registration', label: 'Vehicle registration' }, { key: 'id_number', label: 'ID number' }, { key: 'policy_number', label: 'Policy number' }],
    valueKeys: ['amount_claimed'],
    checkExpiry: false,
    freshFor: {},
    documents: [
      'claim_form', 'police_report', 'drivers_licence', 'vehicle_registration', 'repair_quote', 'assessor_report', 'invoice', 'receipt', 'id_document',
      'policy_schedule', 'proof_of_ownership', 'damage_photo', 'death_certificate', 'burial_permit', 'affidavit', 'medical_report',
    ],
    checklists: {
      'Motor comprehensive': [need('claim_form'), need('drivers_licence'), need('vehicle_registration'), need('police_report'), need('repair_quote'), maybe('assessor_report'), maybe('damage_photo')],
      'Motor third party': [need('claim_form'), need('drivers_licence'), need('vehicle_registration'), need('police_report'), maybe('repair_quote')],
      'Funeral and life': [need('claim_form'), need('death_certificate'), need('id_document'), maybe('burial_permit'), maybe('affidavit')],
      Medical: [need('claim_form'), need('id_document'), need('medical_report'), need('invoice')],
      Property: [need('claim_form'), need('proof_of_ownership'), need('repair_quote'), maybe('police_report'), maybe('damage_photo')],
      Agriculture: [need('claim_form'), need('proof_of_ownership'), need('assessor_report'), maybe('damage_photo')],
    },
    ai: {
      file: 'an insurance claim file',
      reader: 'a claims handler',
      keys: 'claimant_name, driver_name, id_number, policy_number, claim_number, vehicle_registration, loss_date, claimant_email, claimant_phone, policy_start, policy_end, sum_insured, amount_claimed, amount_total, quote_date, invoice_date, quote_number, invoice_number, supplier_name, police_case_number, date_of_death, deceased_name, licence_number',
      look: "names, ID numbers, registrations, policy numbers or dates that differ across documents; loss dates outside the policy period; a quote that differs from the assessor's report; mixed currencies; dates that are out of sequence",
      never: 'Never recommend approving, rejecting or settling a claim, never choose between quotes',
    },
  },

  lending: {
    id: 'lending',
    name: 'Bank and microfinance loans',
    blurb: 'Personal, business, home and vehicle loan applications.',
    words: {
      file: 'application', File: 'Application', aFile: 'an application', files: 'applications', desk: 'Loans desk', team: 'loans team', officer: 'credit officer',
      kind: 'Type of loan', source: 'Branch or agent', value: 'Loan amount',
      publicTitle: 'Send your loan documents', publicHint: 'application form, ID, payslips, bank statements, proof of address',
    },
    fields: {
      person: { label: 'Applicant', key: 'applicant_name', hint: 'The person or business asking for the loan. Not a guarantor, employer or spouse.' },
      reference: { label: 'Application number', key: 'application_number', hint: "The lender's own number for this application. Not an account or ID number." },
      subject: { label: 'Security offered', key: 'security_offered', hint: 'What secures the loan, in a few words, such as a vehicle registration or a stand number.' },
      event: { label: 'Application date', key: 'application_date' },
      start: null,
      end: null,
    },
    cover: false,
    compare: [{ key: 'id_number', label: "Applicant's ID number" }, { key: 'account_number', label: 'Account number' }, { key: 'company_registration_number', label: 'Company registration number' }],
    valueKeys: ['loan_amount'],
    checkExpiry: true,
    freshFor: { payslip: THREE_MONTHS, bank_statement: THREE_MONTHS, proof_of_address: THREE_MONTHS, employment_letter: THREE_MONTHS },
    documents: [
      'loan_application', 'id_document', 'proof_of_address', 'payslip', 'bank_statement', 'employment_letter', 'credit_report', 'financial_statements',
      'tax_clearance', 'company_registration', 'business_plan', 'title_deed', 'valuation_report', 'vehicle_registration', 'guarantee', 'invoice', 'affidavit',
    ],
    checklists: {
      'Personal loan': [need('loan_application'), need('id_document'), need('payslip'), need('bank_statement'), need('proof_of_address'), maybe('employment_letter'), maybe('credit_report')],
      'Business loan': [need('loan_application'), need('company_registration'), need('id_document'), need('financial_statements'), need('bank_statement'), need('tax_clearance'), maybe('business_plan'), maybe('guarantee')],
      'Home loan': [need('loan_application'), need('id_document'), need('payslip'), need('bank_statement'), need('title_deed'), need('valuation_report'), maybe('proof_of_address')],
      'Vehicle finance': [need('loan_application'), need('id_document'), need('payslip'), need('bank_statement'), need('invoice'), maybe('vehicle_registration')],
    },
    ai: {
      file: 'a loan application file',
      reader: 'a credit officer',
      keys: "applicant_name, id_number (the applicant's only; use guarantor_id_number or spouse_id_number for anyone else), application_number, application_date, applicant_email, applicant_phone, security_offered, loan_amount, loan_purpose, employer_name, gross_pay, net_pay, pay_period, account_number (the account the applicant's salary or income is paid into), statement_start, statement_end, opening_balance, closing_balance, company_registration_number, tax_number, guarantor_name, valuation_amount, document_date (when the document was issued, or the last day it covers), expiry_date, amount_total, invoice_number, supplier_name",
      look: 'names, ID numbers, addresses, employers or account numbers that differ across documents; pay on a payslip that does not appear in the bank statement for the same month; gaps between statement dates; income or debts on the form that differ from the evidence; mixed currencies; documents dated after the application',
      never: 'Never recommend approving or declining a loan, never score or rate the applicant, never say whether they can afford it, and never mention sex, age, marital status, religion or ethnicity as a concern',
    },
  },

  legal: {
    id: 'legal',
    name: 'Law firm matters',
    blurb: 'Client intake, litigation, conveyancing, estates and family matters.',
    words: {
      file: 'matter', File: 'Matter', aFile: 'a matter', files: 'matters', desk: 'Matters desk', team: 'legal team', officer: 'responsible lawyer',
      kind: 'Type of matter', source: 'Referred by', value: 'Amount in dispute or price',
      publicTitle: 'Send your documents to your lawyer', publicHint: 'ID, letters, contracts, court papers, statements',
    },
    fields: {
      person: { label: 'Client', key: 'client_name', hint: "The firm's own client. Never the other side. Empty when the documents do not make this clear." },
      reference: { label: 'Case number', key: 'case_number', hint: "The court's or registry's number for this matter." },
      subject: { label: 'Other party', key: 'other_party', hint: 'The person or business on the other side.' },
      event: { label: 'Next deadline', key: 'next_deadline', hint: 'The next court date or deadline that a document states. Never work one out from court rules.' },
      start: null,
      end: null,
    },
    cover: false,
    compare: [{ key: 'case_number', label: 'Case number' }],
    valueKeys: ['amount_in_dispute', 'purchase_price', 'estate_value'],
    checkExpiry: true,
    freshFor: { proof_of_address: THREE_MONTHS },
    documents: [
      'engagement_letter', 'id_document', 'proof_of_address', 'power_of_attorney', 'court_papers', 'court_order', 'witness_statement', 'affidavit', 'contract',
      'correspondence', 'title_deed', 'sale_agreement', 'tax_clearance', 'will', 'death_certificate', 'marriage_certificate', 'birth_certificate', 'company_registration', 'bank_statement', 'invoice',
    ],
    checklists: {
      Litigation: [need('engagement_letter'), need('id_document'), need('court_papers'), need('correspondence'), maybe('witness_statement'), maybe('contract'), maybe('power_of_attorney')],
      Conveyancing: [need('engagement_letter'), need('id_document'), need('sale_agreement'), need('title_deed'), need('tax_clearance'), maybe('power_of_attorney'), maybe('marriage_certificate')],
      'Deceased estate': [need('engagement_letter'), need('death_certificate'), need('id_document'), need('will'), maybe('title_deed'), maybe('bank_statement'), maybe('marriage_certificate')],
      'Divorce and family': [need('engagement_letter'), need('id_document'), need('marriage_certificate'), maybe('birth_certificate'), maybe('affidavit'), maybe('bank_statement')],
      'Commercial contract': [need('engagement_letter'), need('company_registration'), need('contract'), maybe('correspondence'), maybe('id_document')],
    },
    ai: {
      file: 'a law firm matter file',
      reader: 'a lawyer',
      keys: 'client_name, other_party, case_number, court_name, next_deadline, hearing_date, filing_date, client_email, client_phone, id_number, signature_date, effective_date, termination_date, governing_law, amount_in_dispute, purchase_price, estate_value, property_description, title_deed_number, judge_name, opposing_lawyer, date_of_death, deceased_name, expiry_date, document_date, amount_total, invoice_number',
      look: 'names, case numbers, property descriptions, prices or dates that differ across documents; documents that are unsigned, undated or missing an annexure they refer to; a statement in one document that another contradicts; dates that are out of sequence; stated deadlines that are close or have passed',
      never: 'Never give legal advice, never predict who will win, never say what the law is, never work out a deadline from rules, and never conclude that a document is valid, privileged or admissible',
    },
  },

  customs: {
    id: 'customs',
    name: 'Freight and customs clearing',
    blurb: 'Import, export and transit shipments.',
    words: {
      file: 'shipment', File: 'Shipment', aFile: 'a shipment', files: 'shipments', desk: 'Shipments desk', team: 'clearing team', officer: 'clearing agent',
      kind: 'Type of shipment', source: 'Agent or border post', value: 'Shipment value',
      publicTitle: 'Send your shipment documents', publicHint: 'commercial invoice, packing list, bill of lading, permits, certificates',
    },
    fields: {
      person: { label: 'Importer or exporter', key: 'client_name', hint: 'The business whose goods are being cleared. Not the carrier or the clearing agent.' },
      reference: { label: 'Bill of lading or waybill', key: 'transport_document_number' },
      subject: { label: 'Container or truck', key: 'container_number' },
      event: { label: 'Arrival date', key: 'arrival_date' },
      start: null,
      end: null,
    },
    cover: false,
    compare: [{ key: 'transport_document_number', label: 'Bill of lading or waybill number' }, { key: 'gross_weight', label: 'Gross weight' }, { key: 'package_count', label: 'Number of packages' }],
    valueKeys: ['invoice_total', 'amount_total'],
    checkExpiry: true,
    freshFor: {},
    documents: [
      'commercial_invoice', 'packing_list', 'transport_document', 'certificate_of_origin', 'import_permit', 'customs_declaration', 'health_certificate', 'insurance_certificate',
      'conformity_certificate', 'tax_clearance', 'company_registration', 'proof_of_payment', 'power_of_attorney',
    ],
    checklists: {
      'Commercial import': [need('commercial_invoice'), need('packing_list'), need('transport_document'), need('certificate_of_origin'), need('tax_clearance'), maybe('import_permit'), maybe('conformity_certificate'), maybe('insurance_certificate')],
      'Food and agricultural import': [need('commercial_invoice'), need('packing_list'), need('transport_document'), need('import_permit'), need('health_certificate'), maybe('certificate_of_origin')],
      Export: [need('commercial_invoice'), need('packing_list'), need('transport_document'), need('customs_declaration'), maybe('certificate_of_origin')],
      Transit: [need('commercial_invoice'), need('transport_document'), need('customs_declaration'), maybe('packing_list')],
    },
    ai: {
      file: 'a customs clearing file',
      reader: 'a clearing agent',
      keys: 'client_name, supplier_name, transport_document_number, container_number, arrival_date, shipping_date, client_email, client_phone, invoice_number, invoice_date, invoice_total, amount_total, currency, trade_term (such as CIF or FOB), country_of_origin, port_of_entry, gross_weight (with its unit), net_weight, package_count, tariff_code, permit_number, expiry_date, document_date, tax_number',
      look: 'goods, quantities, weights, package counts, container numbers, values, countries of origin or trade terms that differ between the invoice, packing list and transport document; permits that do not cover the goods or the dates; mixed currencies; a tariff code that differs between documents',
      never: 'Never decide a tariff code, a duty amount or whether goods may enter, and never advise on how to lower duty',
    },
  },

  property: {
    id: 'property',
    name: 'Property letting and sales',
    blurb: 'Tenant applications, leases and sales.',
    words: {
      file: 'file', File: 'File', aFile: 'a file', files: 'files', desk: 'Property desk', team: 'property team', officer: 'property manager',
      kind: 'Type of file', source: 'Agent or branch', value: 'Rent or price',
      publicTitle: 'Send your property documents', publicHint: 'application form, ID, payslips, bank statements, references',
    },
    fields: {
      person: { label: 'Applicant or client', key: 'applicant_name', hint: 'The person renting, buying or selling through this agency.' },
      reference: { label: 'Title deed or lease number', key: 'title_or_lease_number' },
      subject: { label: 'Property', key: 'property_address', hint: 'The address or stand number of the property being let or sold. Not where the applicant lives now.' },
      event: { label: 'Move-in or transfer date', key: 'move_in_date' },
      start: { label: 'Lease starts', key: 'lease_start' },
      end: { label: 'Lease ends', key: 'lease_end' },
    },
    cover: false,
    compare: [{ key: 'title_or_lease_number', label: 'Title deed or lease number' }],
    valueKeys: ['monthly_rent', 'purchase_price'],
    checkExpiry: true,
    freshFor: { payslip: THREE_MONTHS, bank_statement: THREE_MONTHS, employment_letter: THREE_MONTHS },
    documents: [
      'tenant_application', 'id_document', 'proof_of_address', 'payslip', 'bank_statement', 'employment_letter', 'reference_letter', 'lease_agreement', 'sale_agreement',
      'title_deed', 'valuation_report', 'inspection_report', 'tax_clearance', 'company_registration', 'power_of_attorney', 'proof_of_payment',
    ],
    checklists: {
      'Tenant application': [need('tenant_application'), need('id_document'), need('payslip'), need('bank_statement'), maybe('reference_letter'), maybe('employment_letter')],
      'Commercial lease': [need('tenant_application'), need('company_registration'), need('id_document'), need('bank_statement'), maybe('tax_clearance'), maybe('reference_letter')],
      'Property sale': [need('sale_agreement'), need('title_deed'), need('id_document'), maybe('valuation_report'), maybe('tax_clearance'), maybe('proof_of_payment')],
    },
    ai: {
      file: 'a property file',
      reader: 'a property manager',
      keys: 'applicant_name, landlord_name, seller_name, buyer_name, id_number, title_or_lease_number, property_address, current_address, move_in_date, lease_start, lease_end, applicant_email, applicant_phone, monthly_rent, deposit, purchase_price, employer_name, net_pay, statement_start, statement_end, document_date (when the document was issued, or the last day it covers), expiry_date, amount_total',
      look: 'names, ID numbers, property descriptions, rents, prices or dates that differ across documents; income on the form that differs from the payslips or bank statements; agreements that are unsigned or missing pages; mixed currencies; dates that are out of sequence',
      never: 'Never recommend accepting or refusing a person, never score or rate them, and never mention sex, age, marital status, family size, religion, ethnicity or nationality as a concern',
    },
  },

  hiring: {
    id: 'hiring',
    name: 'Staff onboarding',
    blurb: 'Paperwork for new employees, after the decision to hire.',
    words: {
      file: 'staff file', File: 'Staff file', aFile: 'a staff file', files: 'staff files', desk: 'Onboarding desk', team: 'people team', officer: 'HR officer',
      kind: 'Type of role', source: 'Department or branch', value: 'Pay',
      publicTitle: 'Send your new-starter documents', publicHint: 'ID, signed contract, certificates, bank details, tax details',
    },
    fields: {
      person: { label: 'New employee', key: 'employee_name' },
      reference: { label: 'Employee number', key: 'employee_number' },
      subject: { label: 'Job title', key: 'job_title' },
      event: { label: 'Start date', key: 'start_date' },
      start: null,
      end: null,
    },
    cover: false,
    compare: [{ key: 'id_number', label: 'ID number' }, { key: 'account_number', label: 'Bank account number' }, { key: 'tax_number', label: 'Tax number' }],
    valueKeys: ['salary'],
    checkExpiry: true,
    freshFor: { proof_of_address: THREE_MONTHS, police_clearance: 183 },
    documents: [
      'employment_contract', 'id_document', 'work_permit', 'qualification', 'cv', 'reference_letter', 'proof_of_address', 'bank_details', 'tax_details',
      'police_clearance', 'medical_report', 'drivers_licence', 'professional_licence',
    ],
    checklists: {
      'Office staff': [need('employment_contract'), need('id_document'), need('bank_details'), need('tax_details'), need('qualification'), maybe('reference_letter'), maybe('proof_of_address')],
      Driver: [need('employment_contract'), need('id_document'), need('drivers_licence'), need('police_clearance'), need('bank_details'), need('tax_details'), maybe('medical_report')],
      'Licensed professional': [need('employment_contract'), need('id_document'), need('professional_licence'), need('qualification'), need('bank_details'), need('tax_details'), maybe('police_clearance')],
      'Foreign employee': [need('employment_contract'), need('id_document'), need('work_permit'), need('qualification'), need('bank_details'), need('tax_details')],
    },
    ai: {
      file: 'a new employee file',
      reader: 'an HR officer',
      keys: "employee_name, id_number, employee_number, job_title, start_date, employee_email, employee_phone, salary, bank_name, account_number, tax_number, qualification_name, institution, date_awarded, licence_number, permit_number, previous_employer, document_date, expiry_date",
      look: 'names, ID numbers, bank or tax numbers, job titles, pay or dates that differ across documents; a contract that is unsigned; a licence or permit that expires before or soon after the start date; qualifications the contract requires that are not in the file',
      never: 'Never rank, score or recommend a person, never say whether to hire or dismiss, and never comment on age, sex, pregnancy, health, disability, marital status, religion, ethnicity or a criminal record beyond whether the document is in the file',
    },
  },
};

export const DEFAULT_INDUSTRY = 'insurance';
export const industryOf = (row: { industry?: string | null } | null | undefined): Industry => industries[row?.industry ?? ''] ?? industries[DEFAULT_INDUSTRY];

/** The part the screens need. */
export const industryView = ({ id, name, words, fields, cover }: Industry) => ({ id, name, words, fields, cover });
export type IndustryView = ReturnType<typeof industryView>;
