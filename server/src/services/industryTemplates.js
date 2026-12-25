/**
 * Industry templates: the ONLY place industry knowledge lives. Adding an industry = adding an entry
 * here (or none at all: unknown industries fall back to the generic template). Company-specific
 * facts (services, prices, FAQs) never live here; they come from the company profile.
 */
const f = (key, label, question, type = 'text', extra = {}) => ({ key, label, question, type, ...extra });

const CONSULT_FIELD = f('consultationStatus', 'Consultation preference', 'Would you prefer a consultation, a software demonstration, a callback, or no follow-up?', 'select', {
  options: ['not_discussed', 'interested', 'scheduled', 'declined', 'callback_requested']
});

export const DEFAULT_PIPELINE_STAGES = [
  { id: 'new', label: 'New Lead' },
  { id: 'contact_attempted', label: 'Contact Attempted' },
  { id: 'contacted', label: 'Contacted' },
  { id: 'interested', label: 'Interested' },
  { id: 'qualified', label: 'Qualified' },
  { id: 'followup_scheduled', label: 'Follow-up' },
  { id: 'consultation_booked', label: 'Consultation Booked' },
  { id: 'converted', label: 'Converted' },
  { id: 'not_interested', label: 'Not Interested' }
];

export const INDUSTRY_TEMPLATES = {
  software: {
    id: 'software',
    label: 'Software Development & Technology',
    keywords: ['software', 'technology', 'it services', 'app development', 'web development', 'automation', 'saas', 'tech'],
    consultationLabel: 'technical consultation',
    appointmentTypes: ['Technical Consultation', 'Software Demo', 'Requirement Discussion', 'Project Meeting'],
    followUpCategories: ['Technical consultation', 'Software demo', 'Requirements review', 'Proposal follow-up', 'After appointment', 'Customer callback'],
    pipelineStages: DEFAULT_PIPELINE_STAGES,
    qualificationFields: [
      f('businessType', 'Business type', 'What type of business do you operate?'),
      f('softwareRequired', 'Software requirements', 'What kind of website, app, CRM, ERP or custom software are you looking for?'),
      f('existingTechnology', 'Existing website or software', 'Do you already have a website or software in use?'),
      f('automationRequirements', 'Automation requirements', 'Which processes are handled manually today that you would like to automate?'),
      f('projectBudget', 'Project budget', 'Do you have an approximate budget in mind for this project?', 'text'),
      f('projectTimeline', 'Expected timeline', 'When are you hoping to start or have this ready?'),
      CONSULT_FIELD
    ],
    discoveryTopics: ['what the business does', 'current website / software / CRM', 'manual processes', 'mobile app need', 'automation interest', 'voice calling or WhatsApp automation need', 'budget range', 'timeline', 'consultation or demo'],
    objections: [
      ['We already have a website/software', 'Acknowledge it, ask what is not working well or what they would like to improve; do not criticise their current system.'],
      ['Too expensive / what is the cost?', 'Explain that cost depends on scope; quote only approved pricing; otherwise offer a consultation where the team scopes it.'],
      ['Not sure we need this', 'Ask which task takes the most manual time and relate the service to that; no pressure.'],
      ['Send details on WhatsApp/email', 'Ask permission, note the preferred channel, and promise only what the team can actually send.']
    ],
    compliance: ['Do not promise delivery dates, fixed prices or specific technical outcomes unless they are in the approved facts.'],
    campaignTemplates: [
      { name: 'Website Development', serviceName: 'Website Development', objective: 'Understand the prospect’s website requirements and offer a software consultation.', direction: 'outbound' },
      { name: 'Software Consultation', serviceName: 'Software Consultation', serviceNames: ['Custom Software Development', 'Website Development', 'Mobile App Development', 'AI-powered Business Solutions'], objective: 'Understand the prospect’s software requirements and arrange a consultation.', direction: 'outbound' },
      { name: 'CRM Solutions', serviceName: 'CRM Solutions', serviceNames: ['CRM Development', 'Lead Management Software'], objective: 'Understand the prospect’s CRM workflow and arrange a requirements discussion.', direction: 'outbound' },
      { name: 'Business Automation', serviceName: 'Business Automation', serviceNames: ['Business Process Automation', 'WhatsApp Automation'], objective: 'Understand the prospect’s manual workflow and arrange an automation consultation.', direction: 'outbound' },
      { name: 'AI Calling Demo', serviceName: 'AI Calling Demo', serviceNames: ['AI Voice Calling Solutions'], objective: 'Understand the prospect’s voice automation needs and offer a demo discussion.', direction: 'outbound' },
      { name: 'Customer Follow-up', objective: 'Follow up on a previous company interaction and record the customer’s current preference.', direction: 'outbound' }
    ]
  },
  marketing: {
    id: 'marketing',
    label: 'Marketing, Branding & Digital Growth',
    keywords: ['marketing', 'branding', 'advertis', 'agency', 'digital growth', 'seo', 'social media', 'creative'],
    consultationLabel: 'marketing consultation',
    appointmentTypes: ['Marketing Consultation', 'Strategy Meeting', 'Marketing Audit', 'Campaign Discussion'],
    followUpCategories: ['Marketing consultation', 'Strategy follow-up', 'Marketing audit', 'Campaign discussion', 'After appointment', 'Customer callback'],
    pipelineStages: DEFAULT_PIPELINE_STAGES,
    qualificationFields: [
      f('businessType', 'Business type', 'What type of business do you operate?'),
      f('marketingRequirements', 'Marketing requirement', 'What marketing, branding or growth challenge would you like help with?'),
      f('currentChannels', 'Current marketing channels', 'What marketing are you doing right now, for example social media or paid ads?'),
      f('advertisingRequirements', 'Advertising requirements', 'Are you running or planning paid advertising campaigns?'),
      f('monthlyBudget', 'Monthly marketing budget', 'What monthly budget range have you set aside for marketing?'),
      f('targetAudience', 'Target audience', 'Who is your target audience?'),
      f('growthObjectives', 'Growth objectives', 'What growth objective would you like your marketing to support?'),
      CONSULT_FIELD
    ],
    discoveryTopics: ['what the business does', 'current marketing activities', 'social media presence', 'paid advertising', 'quality and volume of leads', 'target audience', 'branding or content needs', 'main challenges', 'monthly budget', 'consultation'],
    objections: [
      ['We already have a marketing person/agency', 'Respect it; ask what is working and what gaps remain; offer a no-obligation consultation as a second opinion.'],
      ['Will this guarantee leads or sales?', 'Be honest: no one can guarantee leads, sales, revenue or ad results. Explain that the team studies the business and recommends a plan.'],
      ['Marketing is too expensive', 'Do not quote prices unless approved; ask the budget range and offer the consultation to fit a plan to it.'],
      ['Tried ads before, did not work', 'Empathise, ask what was tried, and suggest the team can review what went wrong in a consultation.']
    ],
    compliance: ['Never promise or imply guaranteed leads, sales, revenue, rankings, followers or advertising results.', 'Do not claim past client results unless listed in approved facts.'],
    campaignTemplates: [
      { name: 'Marketing Consultation', serviceName: 'Marketing Consultation', objective: 'Understand the prospect’s marketing goals and arrange a consultation.', direction: 'outbound' },
      { name: 'Branding', serviceName: 'Branding', serviceNames: ['Brand Strategy', 'Brand Identity'], objective: 'Understand the prospect’s branding goals and arrange a consultation.', direction: 'outbound' },
      { name: 'Social Media Marketing', serviceName: 'Social Media Marketing', objective: 'Understand the prospect’s social media goals and arrange a consultation.', direction: 'outbound' },
      { name: 'Performance Marketing', serviceName: 'Performance Marketing', objective: 'Understand the prospect’s paid growth goals and arrange a consultation.', direction: 'outbound' },
      { name: 'Lead Generation Consultation', serviceName: 'Lead Generation Consultation', serviceNames: ['Lead Generation'], objective: 'Understand the prospect’s lead generation goals and arrange a consultation.', direction: 'outbound' },
      { name: 'Customer Follow-up', objective: 'Follow up on a previous company interaction and record the customer’s current preference.', direction: 'outbound' }
    ]
  },
  healthcare: {
    id: 'healthcare',
    label: 'Healthcare',
    keywords: ['health', 'clinic', 'hospital', 'medical', 'dental', 'pharma', 'diagnostic', 'wellness'],
    consultationLabel: 'appointment',
    appointmentTypes: ['Consultation', 'Follow-up Appointment', 'New Patient Appointment'],
    pipelineStages: DEFAULT_PIPELINE_STAGES,
    qualificationFields: [
      f('patientNeed', 'Reason for enquiry', 'What are you looking for help with?'),
      f('preferredService', 'Preferred service', 'Which of our services are you interested in?'),
      f('preferredDoctorOrDepartment', 'Preferred department', 'Do you prefer a particular doctor or department?'),
      f('urgency', 'Urgency', 'How soon do you need the appointment?', 'select', { options: ['emergency', 'this_week', 'this_month', 'flexible'] }),
      f('preferredSlot', 'Preferred slot', 'Which day and time suits you?'),
      CONSULT_FIELD
    ],
    discoveryTopics: ['reason for calling', 'service of interest', 'urgency', 'preferred slot'],
    objections: [['Is it expensive?', 'Quote only approved fees; otherwise offer a callback from the front desk.']],
    compliance: ['Never give medical advice, diagnosis or treatment suggestions.', 'For emergencies, tell the caller to contact local emergency services immediately.', 'Do not collect sensitive health details beyond what is needed to book.'],
    campaignTemplates: [
      { name: 'Appointment reminders', objective: 'Remind patients of upcoming appointments and reschedule if needed.', direction: 'outbound' },
      { name: 'Inbound appointment booking', objective: 'Book appointments for inbound callers.', direction: 'inbound' }
    ]
  },
  education: {
    id: 'education',
    label: 'Education & Training',
    keywords: ['education', 'school', 'college', 'coaching', 'training', 'course', 'university', 'academy', 'tutor'],
    consultationLabel: 'counselling session',
    appointmentTypes: ['Course Consultation', 'Counselling Session', 'Program Discussion'],
    pipelineStages: DEFAULT_PIPELINE_STAGES,
    qualificationFields: [
      f('learnerProfile', 'Learner profile', 'Who is the course for, and what is their current level or class?'),
      f('courseInterest', 'Course interest', 'Which course or program are you interested in?'),
      f('goal', 'Learning goal', 'What do you want to achieve with it?'),
      f('preferredMode', 'Preferred mode', 'Do you prefer online or classroom learning?', 'select', { options: ['online', 'classroom', 'hybrid', 'undecided'] }),
      f('startTimeline', 'Start timeline', 'When would you like to start?'),
      f('feeExpectation', 'Fee expectation', 'Do you have a fee range in mind?'),
      CONSULT_FIELD
    ],
    discoveryTopics: ['learner and level', 'course of interest', 'goal', 'mode', 'start date', 'fees', 'counselling'],
    objections: [['Fees are high', 'Quote only approved fees; mention only approved scholarships or plans; offer counselling.']],
    compliance: ['Do not guarantee admissions, jobs, grades or placements.'],
    campaignTemplates: [
      { name: 'Admission enquiries', objective: 'Understand the learner\'s goals and book a counselling session.', direction: 'outbound' },
      { name: 'Inbound admissions', objective: 'Answer course questions and schedule counselling.', direction: 'inbound' }
    ]
  },
  manufacturing: {
    id: 'manufacturing',
    label: 'Manufacturing & Industrial',
    keywords: ['manufactur', 'industrial', 'factory', 'machinery', 'fabricat', 'production', 'supplier', 'wholesale'],
    consultationLabel: 'sales discussion',
    appointmentTypes: ['Technical Discussion', 'Product Demo', 'Requirements Meeting', 'Quotation Review'],
    pipelineStages: DEFAULT_PIPELINE_STAGES,
    qualificationFields: [
      f('businessType', 'Business type', 'What type of business are you, for example a distributor, OEM or end user?'),
      f('productRequirement', 'Product requirement', 'Which products are you looking for?'),
      f('quantity', 'Quantity', 'What quantity do you need, one-time or recurring?'),
      f('specifications', 'Specifications', 'Do you have specific specifications or standards?'),
      f('deliveryTimeline', 'Delivery timeline', 'By when do you need delivery?'),
      f('budget', 'Budget', 'Do you have a target price or budget range?'),
      CONSULT_FIELD
    ],
    discoveryTopics: ['type of buyer', 'product requirement', 'quantity', 'specifications', 'timeline', 'budget'],
    objections: [['Your price is higher', 'Do not negotiate or quote unless approved; offer a call from the sales team with a formal quotation.']],
    compliance: ['Do not state certifications, capacities, lead times or prices unless they are in approved facts.'],
    campaignTemplates: [{ name: 'Quote requests', objective: 'Capture requirements and arrange a quotation discussion.', direction: 'outbound' }]
  },
  retail: {
    id: 'retail',
    label: 'Retail & E-commerce',
    keywords: ['retail', 'e-commerce', 'ecommerce', 'store', 'shop', 'fashion', 'grocery'],
    consultationLabel: 'callback',
    appointmentTypes: ['Product Consultation', 'Order Discussion', 'Customer Support Appointment'],
    pipelineStages: DEFAULT_PIPELINE_STAGES,
    qualificationFields: [
      f('productInterest', 'Product interest', 'What are you looking for?'),
      f('purchaseTimeline', 'Purchase timeline', 'When are you planning to buy?'),
      f('budget', 'Budget', 'Do you have a budget range?'),
      f('preferredChannel', 'Preferred channel', 'Do you prefer to buy online or visit the store?', 'select', { options: ['online', 'store', 'either'] }),
      CONSULT_FIELD
    ],
    discoveryTopics: ['what they want', 'timeline', 'budget', 'channel'],
    objections: [['Cheaper elsewhere', 'Do not match prices or invent offers; mention only approved offers.']],
    compliance: ['State only approved prices, offers and stock information.'],
    campaignTemplates: [{ name: 'Customer outreach', objective: 'Understand customer needs and share approved offers.', direction: 'outbound' }]
  },
  generic: {
    id: 'generic',
    label: 'General Business',
    keywords: [],
    consultationLabel: 'consultation',
    appointmentTypes: ['Consultation', 'Product or Service Demo', 'Requirements Discussion', 'Follow-up Meeting'],
    followUpCategories: ['Consultation follow-up', 'Requirements review', 'Proposal follow-up', 'After appointment', 'Customer callback', 'General follow-up'],
    pipelineStages: DEFAULT_PIPELINE_STAGES,
    qualificationFields: [
      f('businessType', 'Customer / business type', 'Could you tell me a little about yourself or your business?'),
      f('requirement', 'Requirement', 'What are you looking for?'),
      f('currentSolution', 'Current solution', 'What are you using or doing at the moment?'),
      f('budget', 'Budget', 'Do you have an approximate budget in mind?'),
      f('timeline', 'Timeline', 'When would you like to get started?'),
      CONSULT_FIELD
    ],
    discoveryTopics: ['who they are', 'what they need', 'current solution', 'budget', 'timeline', 'consultation'],
    objections: [
      ['Not interested', 'Thank them, ask permission to follow up later, otherwise close politely.'],
      ['What does it cost?', 'Quote only approved pricing; otherwise offer a callback from the team.']
    ],
    compliance: [],
    campaignTemplates: [
      { name: 'Outbound enquiries', objective: 'Understand customer needs and arrange a consultation.', direction: 'outbound' },
      { name: 'Inbound enquiries', objective: 'Answer enquiries and arrange a consultation.', direction: 'inbound' }
    ]
  }
};

export function detectIndustryKey(industry = '', description = '') {
  const hay = `${industry} ${description}`.toLowerCase();
  const exact = Object.values(INDUSTRY_TEMPLATES).find((t) => t.id === String(industry).toLowerCase().trim());
  if (exact) return exact.id;
  let best = { id: 'generic', score: 0 };
  for (const t of Object.values(INDUSTRY_TEMPLATES)) {
    // The industry line weighs more than the free-text description.
    const score = t.keywords.reduce((n, k) => n + (String(industry).toLowerCase().includes(k) ? 3 : 0) + (hay.includes(k) ? 1 : 0), 0);
    if (score > best.score) best = { id: t.id, score };
  }
  return best.id;
}

export function templateFor(profileOrKey) {
  const key = typeof profileOrKey === 'string'
    ? profileOrKey
    : (profileOrKey?.industryKey || detectIndustryKey(profileOrKey?.industry, profileOrKey?.description));
  return INDUSTRY_TEMPLATES[key] || INDUSTRY_TEMPLATES.generic;
}

/** Campaign templates are built from the company’s confirmed offering catalog. */
export function campaignTemplatesFor(profile = {}) {
  const template = templateFor(profile);
  const approvedServices = [...(profile.products || []), ...(profile.services || [])]
    .map((item) => typeof item === 'string' ? item.trim() : String(item?.name || '').trim())
    .filter(Boolean);
  const confirmed = new Map([...(profile.products || []), ...(profile.services || [])]
    .filter((item) => typeof item === 'string' || item?.status === 'confirmed')
    .map((item) => (typeof item === 'string' ? item : item.name).trim())
    .map((name) => [name.toLowerCase(), name]));
  const base = (template.campaignTemplates || []).flatMap((item) => {
    if (!item.serviceName) return [item];
    const matches = [item.serviceName, ...(item.serviceNames || [])]
      .map((name) => confirmed.get(name.toLowerCase()))
      .filter(Boolean);
    return matches.length ? [{ ...item, serviceName: matches[0] }] : [];
  });
  const serviceTemplates = approvedServices
    .filter((service) => confirmed.has(service.toLowerCase()))
    .filter((service) => !base.some((item) => item.serviceName?.toLowerCase() === service.toLowerCase()))
    .map((service) => ({
      name: service,
      serviceName: service,
      objective: `Understand the customer’s requirements for ${service} and record the preferred next step.`,
      direction: 'outbound'
    }));
  const followUp = (template.campaignTemplates || []).find((item) => item.name === 'Customer Follow-up')
    || { name: 'Customer Follow-up', objective: 'Follow up on a previous company interaction and record the customer’s current preference.', direction: 'outbound' };
  return [...base, ...serviceTemplates, ...(base.some((item) => item.name === 'Customer Follow-up') ? [] : [followUp])];
}

/** Qualification schema for a company: its own saved fields win; otherwise generated from the industry. */
export function qualificationFieldsFor(profile = {}) {
  const saved = profile.qualification?.fields;
  if (Array.isArray(saved) && saved.length) return saved;
  return templateFor(profile).qualificationFields.map((x) => ({ ...x }));
}
