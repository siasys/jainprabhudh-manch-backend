const asyncHandler = require("express-async-handler");
const Admin = require("../model/adminModel");

// H7 (security.md): never log or send the password back.
const withoutPassword = (doc) => {
  const obj = doc && typeof doc.toObject === "function" ? doc.toObject() : { ...doc };
  delete obj.password;
  return obj;
};


// register Api
const adminUser = asyncHandler(async (req, res) =>{
  const email = req.body.email;
  const findUser = await Admin.find({email: email});
    if(findUser.length===0){
    const newUser = await Admin.create(req.body);
    res.json(withoutPassword(newUser));
  } else {
    throw new Error("User Already Exists");
  }
});

// LOGIN API 
const adminLogin = asyncHandler(async (req, res) => {
  const { email, password } = req.body;

  const admin = await Admin.findOne({ email: email });

  if (admin) {
    if (admin.password === password) {
      res.json({ message: 'Login successful', admin: withoutPassword(admin) });
    } else {
      res.status(401).json({ error: 'Invalid password' });
    }
  } else {
    res.status(404).json({ error: 'User not found' });
  }
});



  module.exports = {
    adminUser,
    adminLogin
  };