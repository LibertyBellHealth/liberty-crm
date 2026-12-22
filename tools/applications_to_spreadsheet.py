"""Read every fillable Health application PDF in a folder into one spreadsheet for the CRM import.

Usage:  python3 -I applications_to_spreadsheet.py FOLDER_OF_PDFS OUTPUT.xlsx

One row per application. The column names are the ones the CRM's import screen knows, so it matches
them by itself. It prints counts only, never a value, so its output is safe to share.
The card security code (CVV) is never read into the spreadsheet.
Needs: pip install pypdf openpyxl
"""
import os
import re
import sys
import datetime

from pypdf import PdfReader
from openpyxl import Workbook
from openpyxl.styles import Font

MAX_PEOPLE, MAX_DOCTORS, MAX_MEDS = 8, 6, 8

# The application form's own spellings, put in the CRM's.
FIX = {
    'Insured': {'chips': 'CHIP', 'chip': 'CHIP', 'yes': 'Yes', 'no': 'No'},
    'Account Type': {'checking': 'Checking', 'savings': 'Savings'},
    'Card Type': {'visa': 'Visa', 'mastercard': 'Mastercard', 'amex': 'Amex', 'discover': 'Discover'},
    'Gender': {'male': 'M', 'female': 'F'},
}
ANCIL = [('Dental', 'Dental', 'Dental_Premium'), ('Vision', 'Vision', 'Vision_Premium'), ('Combo', 'Combo', 'Combo_Premium'),
         ('Accident', 'Accident', 'Accident_Premium'), ('Critical Illness', 'Critical', 'Critcal_Premium')]

# Form fields read on purpose, so anything else with a value is reported (by name) as not imported.
NOT_IMPORTED_ON_PURPOSE = {'CVV', 'Household', 'Same'} | {f'AgeRow{i}' for i in range(1, 9)}


def headers():
    h = ['Application file', 'First Name', 'Middle Initial', 'Last Name', 'Date of Birth', 'Gender', 'SSN', 'Married', 'Tobacco',
         'Height', 'Weight', 'Insured', 'Phone', 'Alt Phone', 'Email', 'Email 2', 'Address', 'City', 'State', 'Zip', 'County',
         'Second Address', 'Second City', 'Second State', 'Second Zip', 'Second County', 'Second Address Is For',
         'Plan Name', 'Carrier', 'Network', 'Level', 'Deductible', 'Max Out of Pocket', 'Total Premium', 'Subsidy', 'Premium',
         'App Fee', 'Health Effective', 'Health Pay Date', 'Total Monthly', 'Total First Month', 'Waive Dental',
         'Medicare #', 'Medicare Part A', 'Medicare Part B', 'Medicaid #',
         'Primary Employer', 'Primary Income', 'Spouse Employer', 'Spouse Income',
         'Other Income 1', 'Other Income 1 Amount', 'Other Income 2', 'Other Income 2 Amount', 'Other Income 3', 'Other Income 3 Amount',
         'Total Income', 'Bank Name', 'Account Type', 'Routing Number', 'Account Number', 'Name on Account',
         'Card Type', 'Card Number', 'Card Expiration', 'Agent', 'Submitted By', 'Application Date', 'Lead Source',
         "Mother's Maiden Name", 'Notes', 'Ancillary Pay Date', 'Ancillary Effective', 'Dental Pay Date', 'Dental Effective']
    for label, _, _ in ANCIL:
        h += [label + ' Plan', label + ' Premium']
    for n in range(2, MAX_PEOPLE + 1):
        h += [f'Person {n} {x}' for x in ('First Name', 'Middle Initial', 'Last Name', 'Relation', 'Gender', 'Date of Birth', 'SSN',
                                           'Married', 'Tobacco', 'Height', 'Weight', 'Insured')]
    h += [f'Doctor {n}' for n in range(1, MAX_DOCTORS + 1)]
    for n in range(1, MAX_MEDS + 1):
        h += [f'Medication {n}', f'Medication {n} Mg', f'Medication {n} Frequency']
    return h


TEXT_COLS = {'SSN', 'Routing Number', 'Account Number', 'Card Number', 'Card Expiration', 'Zip', 'Second Zip', 'Phone', 'Alt Phone'} | \
    {f'Person {n} SSN' for n in range(2, MAX_PEOPLE + 1)}


def clean(v):
    if v is None:
        return ''
    v = str(v)
    if v in ('/Off', 'Off'):
        return ''
    return re.sub(r'\s+', ' ', v).strip()


def fix(kind, v):
    return FIX[kind].get(v.lower(), v) if v else v


TWO_DIGIT_YEARS = [0]


def day(v, born=False):
    """MM/DD/YYYY (or M/D/YY) as YYYY-MM-DD; anything else left as typed, for the import to flag.
    A two-digit year: a birth date is never in the future; any other date is the one nearest today
    (01/01/27 is 2027, not 1927)."""
    m = re.fullmatch(r'(\d{1,2})[/-](\d{1,2})[/-](\d{2}|\d{4})', v or '')
    if not m:
        return v
    mo, d, y = int(m.group(1)), int(m.group(2)), int(m.group(3))
    if y < 100:
        TWO_DIGIT_YEARS[0] += 1
        now = datetime.date.today().year
        c = now - now % 100
        if born:
            y += c
            try:
                if datetime.date(y, mo, d) > datetime.date.today():
                    y -= 100
            except ValueError:
                pass
        else:
            y += c
            if y - now > 50:
                y -= 100
            elif now - y > 50:
                y += 100
    try:
        return datetime.date(y, mo, d).isoformat()
    except ValueError:
        return v


def money(v):
    return re.sub(r'^\$\s*', '', v or '')


def row_for(f, name):
    g = lambda k: clean(f.get(k))
    r = {'Application file': name}
    middle = lambda i: g('Middle' if i == 5 else f'Middle{i}')
    married = lambda i: g('Marital' if i == 1 else f'Marital{i}')
    r.update({'First Name': g('First NameRow1'), 'Middle Initial': middle(1), 'Last Name': g('Last NameRow1'),
              'Date of Birth': day(g('Date Of BirthRow1'), True), 'Gender': fix('Gender', g('Dropdown20')), 'SSN': g('SSNRow1'),
              'Married': married(1), 'Tobacco': g('Tobbaco1'), 'Height': g('HeightRow1'), 'Weight': g('WeightRow1'),
              'Insured': fix('Insured', g('Insured1'))})
    r.update({'Phone': g('Phone1'), 'Alt Phone': g('Phone2'), 'Email': g('EMail'), 'Email 2': g('EMail2'),
              'Address': g('Address'), 'City': g('City'), 'State': g('State1'), 'Zip': g('Zip'), 'County': g('County1')})
    mailing = g('Mailing')
    if g('Address_2') or g('City_2') or g('Zip_2'):
        purpose = {'billing': 'Billing', 'mailing': 'Mailing', 'billing/mailing': 'Both'}.get(mailing.lower(), 'Mailing')
        r.update({'Second Address': g('Address_2'), 'Second City': g('City_2'), 'Second State': g('State2'), 'Second Zip': g('Zip_2'),
                  'Second County': g('County2'), 'Second Address Is For': purpose})
    r.update({'Plan Name': g('Plan Name'), 'Network': g('Type'), 'Level': g('Level'), 'Deductible': money(g('Deductible')),
              'Max Out of Pocket': money(g('CoMoop')), 'Total Premium': money(g('Total Premium')), 'Subsidy': money(g('Subsidy')),
              'Premium': money(g('Premium')), 'App Fee': money(g('App_Fee')), 'Health Effective': day(g('Health Effective Date')),
              'Health Pay Date': day(g('Health Pay Date')), 'Total Monthly': money(g('Total Monthly')),
              'Total First Month': money(g('Total First Month')), 'Waive Dental': 'Yes' if g('WaiveDental') in ('/Yes', 'Yes') else ''})
    r.update({'Medicare #': g('Medicare'), 'Medicare Part A': day(g('Part A:')), 'Medicare Part B': day(g('Part B:')), 'Medicaid #': g('Medicaid')})
    # The CRM has no employer phone, so it is kept after the employer's name.
    employer = lambda name_f, ph_f: ' · Ph: '.join(x for x in (g(name_f), g(ph_f)) if x)
    r.update({'Primary Employer': employer('Primary Occupation  Employer', 'Ph Number'), 'Primary Income': money(g('Income')),
              'Spouse Employer': employer('Spouse Occupation  Employer', 'Ph Number_2'), 'Spouse Income': money(g('Income_2')),
              'Other Income 1': g('Other Employers'), 'Other Income 1 Amount': money(g('Income_3')),
              'Other Income 2': g('Other Employers 2'), 'Other Income 2 Amount': money(g('Income_4')),
              'Other Income 3': g('Other Employers 3'), 'Other Income 3 Amount': money(g('Income_5')),
              'Total Income': money(g('Total Income'))})
    r.update({'Bank Name': g('Name of Financial Institution'), 'Account Type': fix('Account Type', g('Type2')),
              'Routing Number': g('Routing Number'), 'Account Number': g('Account Number'), 'Name on Account': g('Primary Name on Account'),
              'Card Type': fix('Card Type', g('Type3')), 'Card Number': g('Card Number'), 'Card Expiration': g('Exp MMYY')})
    r.update({'Agent': g('Agent Name'), 'Submitted By': g('Submitted By'), 'Application Date': day(g('Date')), 'Lead Source': g('Leads'),
              "Mother's Maiden Name": g('Maiden'), 'Notes': g('Notes'),
              'Ancillary Pay Date': day(g('Ancil Pay')), 'Ancillary Effective': day(g('Ancil Effective')),
              'Dental Pay Date': day(g('Dental Pay')), 'Dental Effective': day(g('Dental Effective'))})
    for label, name_f, prem_f in ANCIL:
        r[label + ' Plan'], r[label + ' Premium'] = g(name_f), money(g(prem_f))
    for i in range(2, MAX_PEOPLE + 1):
        p = f'Person {i} '
        r.update({p + 'First Name': g(f'First NameRow{i}'), p + 'Middle Initial': middle(i), p + 'Last Name': g(f'Last NameRow{i}'),
                  p + 'Gender': fix('Gender', g(f'Dropdown{19 + i}')), p + 'Date of Birth': day(g(f'Date Of BirthRow{i}'), True),
                  p + 'SSN': g(f'SSNRow{i}'), p + 'Married': married(i), p + 'Tobacco': g(f'Tobbaco{i}'),
                  p + 'Height': g(f'HeightRow{i}'), p + 'Weight': g(f'WeightRow{i}'), p + 'Insured': fix('Insured', g(f'Insured{i}'))})
    for i in range(1, MAX_DOCTORS + 1):
        r[f'Doctor {i}'] = g(f'Doctor{i}')
    for i in range(1, MAX_MEDS + 1):
        r[f'Medication {i}'], r[f'Medication {i} Mg'], r[f'Medication {i} Frequency'] = g(f'Medication{i}'), g(f"Mg's{i}"), g(f'Frequency{i}')
    return r


# Every form field this script reads.
READ = set()


def fields_of(path):
    reader = PdfReader(path)
    if reader.is_encrypted:
        reader.decrypt('')
    out = {}
    for k, v in (reader.get_fields() or {}).items():
        out[k] = v.get('/V')
    return out


class Spy(dict):
    def get(self, k, d=None):
        READ.add(k)
        return dict.get(self, k, d)


def main(folder, out):
    files = sorted(n for n in os.listdir(folder) if n.lower().endswith('.pdf'))
    cols = headers()
    wb = Workbook()
    ws = wb.active
    ws.title = 'Applications'
    ws.append(cols)
    for c in ws[1]:
        c.font = Font(bold=True)
    ws.freeze_panes = 'B2'
    done, failed, no_form, people, unread = 0, 0, 0, 0, {}
    # File names are often client names, so the screen shows only their position (alphabetical order);
    # the names go to a problems file next to the spreadsheet, which stays on this computer.
    problems = []
    for pos, name in enumerate(files, 1):
        try:
            f = fields_of(os.path.join(folder, name))
        except Exception:
            failed += 1
            print(f'  could not open: PDF #{pos}')
            problems.append(f'#{pos} could not open: {name}')
            continue
        if not f:
            no_form += 1
            print(f'  no fillable fields (a scan or a flattened copy?): PDF #{pos}')
            problems.append(f'#{pos} no fillable fields: {name}')
            continue
        r = row_for(Spy(f), name)
        ws.append([r.get(c, '') for c in cols])
        done += 1
        people += 1 + sum(1 for i in range(2, MAX_PEOPLE + 1) if r[f'Person {i} First Name'] or r[f'Person {i} Last Name'])
        for k, v in f.items():
            if k not in READ and k not in NOT_IMPORTED_ON_PURPOSE and clean(v):
                unread[k] = unread.get(k, 0) + 1
    # Text cells, so Excel keeps leading zeros and long numbers as typed.
    for ci, c in enumerate(cols, 1):
        if c in TEXT_COLS:
            for row in ws.iter_rows(min_row=2, min_col=ci, max_col=ci):
                row[0].number_format = '@'
        ws.column_dimensions[ws.cell(1, ci).column_letter].width = max(10, min(28, len(c) + 2))
    wb.save(out)
    print(f'PDFs found: {len(files)}; read: {done}; could not open: {failed}; not fillable: {no_form}; people: {people}')
    if unread:
        print('Form fields that had values but are not imported (names only): ' + ', '.join(f'{k} ({n})' for k, n in sorted(unread.items())))
    if TWO_DIGIT_YEARS[0]:
        print(f'Dates with a two-digit year (century chosen; spot-check them): {TWO_DIGIT_YEARS[0]}')
    print('Never read into the spreadsheet: the card security code (CVV).')
    if problems:
        pf = os.path.splitext(out)[0] + '-problems.txt'
        with open(pf, 'w') as fh:
            fh.write('\n'.join(problems) + '\n')
        print(f'Which PDFs those are (names, kept on this computer): {pf}')
    print(f'Saved: {out}')


if __name__ == '__main__':
    if len(sys.argv) != 3:
        sys.exit(__doc__)
    main(sys.argv[1], sys.argv[2])
