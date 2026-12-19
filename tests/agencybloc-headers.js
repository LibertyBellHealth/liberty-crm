// AgencyBloc individual-export column names as recorded in agencybloc-import-mapping.md (names only, no data).
const H = ['Individual ID','External ID','Title','First Name','Middle Name','Last Name','Nickname','Full Name','Age',
'Birth Date','Gender','SSN','Drivers License Number','Deceased Date','Individual Status','Individual Type',
'Individual Contact Type','Associated With','Tags','MBI','Medicare Effective Date Part A','Medicare Effective Date Part B',
'Smoker Status','Servicing Agent Name','Additional Agent Name (1st)','Additional Agent Name (2nd)','Additional Agent Name (3rd)',
'Agent/Affiliate Name','PhoneNumber','PhoneExt','PhoneNumber 2','PhoneExt 2','PhoneNumber 3','PhoneExt 3','PhoneNumber 4','PhoneExt 4',
'Email','Secondary Email','Email OptOut','OptOut Change Status','OptOut Change Date','OptOut Changed By','OptOut Notes'];
for (const s of ['', ' 2', ' 3', ' 4', ' 5']) H.push('Street1'+s,'Street2'+s,'City'+s,'StateAbbrev'+s,'Zip Code'+s,'County'+s,'Country'+s,'IsPrimaryAddress'+s,'Description'+s);
H.push('Lead Date','Lead Source','Other Lead Source','Project Code','Total Monthly Premium','Name of Financial Institution',
'Routing Number','Account Number','Account Type','Primary Name on Account','Card Number','Exp: (MM/YY)','Card Type',
'Primary Occupation','Primary Income','Spouse Occupation','Spouse Income','Other Occupation','Other Income','Total Income',
'ACA Plan','Notes','Notes 2','Renewed','Created Date','Created By User','Last Update','Last Updated User',
'Relation ID','External ID 2','Relation Individual ID','Relationship','Relation First Name','Relation Middle Name','Relation Last Name',
'Relation Full Name','Relation Age','Relation Gender','Relation Birth Date','Relation SSN','Relation Smoker Status','Relation Notes','Relation Type',
'Created Date 2','Created By User 2','Last Update 2','Last Updated User 2',
'Note ID','Subject','Note','Pinned','Last Updated 2','File Name');
module.exports = H;
